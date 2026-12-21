"use server";

import { revalidatePath } from "next/cache";
import { POST as receiveInboundText } from "@/app/api/twilio/inbound-sms/route";
import { POST as receiveDeliveryStatus } from "@/app/api/twilio/message-status/route";
import { stampPublicBookingConsent } from "@/lib/booking/public-consent-stamp";
import { readSmsPermissionFacts } from "@/lib/sms/consent-ledger-store";
import { generateSmsConsentRequestToken } from "@/lib/sms/consent-request-token";
import { openDeliveryReceipt, sealDeliveryReceipt } from "@/lib/sms/kappa-delivery-receipt";
import { recordSimulatedReview, type SimulatedReview, type SimulatedReviewForm } from "@/lib/sms/kappa-carrier-review";
import {
  isSyntheticSender,
  onSyntheticKappa,
  simulatedMessageSid,
  simulatedWebhookRequest,
  simulateTexts,
  type SimulatedCarrier,
} from "@/lib/sms/kappa-simulation";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import {
  send24hReminderSmsToClient,
  send2hReminderSmsToClient,
  sendBookingConfirmationSmsToClient,
} from "@/lib/sms/send-appointment";
import { readOwnStudioSmsSender } from "@/lib/sms/sender-status";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { simulatedSkipMessage, twimlReply, type SimulatedDelivery, type SimulatedTextKind, type SimulatorResult } from "./simulator-copy";

const PAGE = "/settings/integrations/text-messaging";
const REVIEWS: readonly SimulatedReview[] = ["Pending", "Needs changes", "Approved"];
const FORMS: readonly SimulatedReviewForm[] = ["number", "business_profile"];
const REPLIES = ["STOP", "START", "HELP"] as const;
const DELIVERY: Record<SimulatedDelivery, { status: string; errorCode: string | null }> = {
  delivered: { status: "delivered", errorCode: null },
  undelivered: { status: "undelivered", errorCode: "30003" },
  carrier_blocked: { status: "undelivered", errorCode: "30034" },
};
const REFUSED: SimulatorResult = { ok: false, message: "Only the owner of a synthetic test studio can use the simulator." };

// Security: every simulator action starts here: synthetic Kappa only, signed-in studio owner only.
async function simulatorOwner() {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!onSyntheticKappa() || practitioner.role !== "owner" || !practitioner.user_id) return null;
  const session = await createClient();
  return { studio, session, admin: createAdminClient() };
}
type SimulatorOwner = NonNullable<Awaited<ReturnType<typeof simulatorOwner>>>;

async function readVisit({ session, studio }: SimulatorOwner, appointmentId: unknown) {
  if (typeof appointmentId !== "string") return null;
  const visit = await session
    .from("appointments")
    .select("id, starts_at, client_id")
    .eq("id", appointmentId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (visit.error || !visit.data?.client_id) return null;
  const client = await session
    .from("clients")
    .select("id, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source")
    .eq("id", visit.data.client_id)
    .eq("studio_id", studio.id)
    .maybeSingle();
  return client.error || !client.data ? null : { id: visit.data.id, startsAt: new Date(visit.data.starts_at), client: client.data };
}

type VisitClient = NonNullable<Awaited<ReturnType<typeof readVisit>>>["client"];

// Constraint: the booking page stamps a first agreement on the client; here only a recorded one earns it.
async function withFirstAgreement({ admin, studio }: SimulatorOwner, client: VisitClient): Promise<VisitClient> {
  const phone = normalizePhoneForSms(client.phone);
  if (!phone || client.sms_consent_at || client.sms_opted_out_at) return client;
  // Security: the ledger knows a phone, not a person, so a number two clients share stamps neither.
  const sharers = await admin.from("clients").select("id").eq("studio_id", studio.id).eq("sms_phone", phone).limit(2);
  if (sharers.error || sharers.data.length !== 1 || sharers.data[0].id !== client.id) return client;
  const read = await readSmsPermissionFacts(admin, studio.id, phone);
  if (!read.ok || read.facts.purposes.length === 0) return client;
  const stamp = await stampPublicBookingConsent(admin, client.id, new Date().toISOString());
  return stamp.result === "error" ? client : { ...client, sms_consent_at: stamp.smsConsentAt, sms_opted_out_at: stamp.smsOptedOutAt };
}

export async function answerSimulatedReviewAction(form: SimulatedReviewForm, review: SimulatedReview): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner || !FORMS.includes(form) || !REVIEWS.includes(review)) return REFUSED;
  const read = await readOwnStudioSmsSender(owner.session, owner.studio.id);
  const recorded = await recordSimulatedReview({
    admin: owner.admin,
    studioId: owner.studio.id,
    senderPhone: read.ok ? (read.sender?.phone_number ?? null) : null,
    form,
    review,
  });
  revalidatePath(PAGE);
  return recorded
    ? { ok: true, message: `Recorded: ${review}.` }
    : { ok: false, message: "The simulated answer was not recorded. Reload and try again." };
}

export async function openSimulatedConsentAction(appointmentId: string): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner) return REFUSED;
  const visit = await readVisit(owner, appointmentId);
  const phone = normalizePhoneForSms(visit?.client.phone ?? null);
  if (!visit || !phone) return { ok: false, message: "This client has no mobile number that can receive texts." };
  const token = generateSmsConsentRequestToken({ studioId: owner.studio.id, clientId: visit.client.id, phoneE164: phone, issuedAt: new Date() });
  return { ok: true, message: "Open the page a client would see, tick the box and save.", consentPath: `/text-consent/${token}` };
}

export async function sendSimulatedTextAction(input: {
  appointmentId: string;
  kind: SimulatedTextKind;
  carrier: SimulatedCarrier;
}): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner) return REFUSED;
  const visit = await readVisit(owner, input?.appointmentId);
  if (!visit) return { ok: false, message: "That appointment could not be read. Reload and try again." };
  const { admin, studio } = owner;
  const currentClient = await withFirstAgreement(owner, visit.client);
  const shared = { admin, appointmentId: visit.id, timezone: studio.timezone, studio, intakeUrl: null };
  const startsAt = visit.startsAt.getTime();
  const window = { startIso: new Date(startsAt - 60_000).toISOString(), endIso: new Date(startsAt + 60_000).toISOString() };
  const send = async () => {
    if (input.kind === "reminder_24h") return send24hReminderSmsToClient({ ...shared, client: currentClient, window, manageUrlFor: () => null });
    if (input.kind === "reminder_2h") return send2hReminderSmsToClient({ ...shared, client: currentClient, window, manageUrlFor: () => null });
    return sendBookingConfirmationSmsToClient({ ...shared, client: currentClient, startsAt: visit.startsAt, manageUrl: null });
  };
  const { outcome, texts } = await simulateTexts(input.carrier === "unreachable" ? "unreachable" : "accepts", send);
  if (outcome.ok) {
    const text = texts.at(-1);
    return { ok: true, message: "Simulated. No real text was sent.", body: text?.body, receipt: text && sealDeliveryReceipt(studio.id, text) };
  }
  if (outcome.skipped) return { ok: false, message: simulatedSkipMessage(outcome.reason) };
  return {
    ok: false,
    message: outcome.error === "twilio_unreachable"
      ? "The carrier could not be reached, so nothing was sent. The text is still ready: send it again."
      : "The text was not sent because of a problem in Hone. Reload and try again.",
  };
}

export async function simulateDeliveryAction(receipt: string, delivery: SimulatedDelivery): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  const answer = Object.hasOwn(DELIVERY, delivery) ? DELIVERY[delivery] : null;
  if (!owner || !answer) return REFUSED;
  const text = openDeliveryReceipt(receipt, owner.studio.id);
  if (!text) return { ok: false, message: "That simulated text could not be found." };
  const response = await receiveDeliveryStatus(
    simulatedWebhookRequest(`/api/twilio/message-status?m=${text.ledgerId}`, {
      MessageSid: text.messageSid,
      MessageStatus: answer.status,
      ...(answer.errorCode ? { ErrorCode: answer.errorCode } : {}),
    }),
  );
  if (!response.ok) return { ok: false, message: "The delivery report was not recorded. Try again." };
  return delivery === "delivered"
    ? { ok: true, message: "Recorded as delivered." }
    : {
        ok: true,
        message: delivery === "carrier_blocked"
          ? "Recorded as blocked. The appointment and client pages show it, and Hone stops texting this client from this number."
          : "Recorded as not delivered. The appointment and client pages now show it.",
      };
}

export async function simulateReplyAction(appointmentId: string, reply: (typeof REPLIES)[number]): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner || !REPLIES.includes(reply)) return REFUSED;
  const visit = await readVisit(owner, appointmentId);
  const from = normalizePhoneForSms(visit?.client.phone ?? null);
  const sender = await resolveStudioSmsSender(owner.admin, owner.studio.id);
  if (!from || !sender.ok || sender.source !== "studio" || !isSyntheticSender(sender.senderE164)) {
    return { ok: false, message: "This needs a client with a mobile number and an approved test number." };
  }
  const response = await receiveInboundText(
    simulatedWebhookRequest("/api/twilio/inbound-sms", { From: from, To: sender.senderE164, Body: reply, MessageSid: simulatedMessageSid() }),
  );
  if (!response.ok) return { ok: false, message: "The reply was not recorded. Try again." };
  return { ok: true, message: `Recorded: the client replied ${reply}.`, body: twimlReply(await response.text()) ?? undefined };
}
