"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { inviteToBookAction } from "@/app/(app)/settings/waitlist/invite-actions";
import { POST as receiveInboundText } from "@/app/api/twilio/inbound-sms/route";
import { POST as receiveDeliveryStatus } from "@/app/api/twilio/message-status/route";
import { sendTextingEmails } from "@/lib/email/send-texting-email";
import { isBookableByNewClient } from "@/lib/booking/consultation";
import { stampPublicBookingConsent } from "@/lib/booking/public-consent-stamp";
import { loadReminderChoices } from "@/lib/portal/reminder-preferences";
import { stopBlocks } from "@/lib/sms/consent-ledger";
import { readSmsPermissionFacts } from "@/lib/sms/consent-ledger-store";
import { generateSmsConsentRequestToken } from "@/lib/sms/consent-request-token";
import { isSmsDestinationBlocked } from "@/lib/sms/destination-block";
import { openDeliveryReceipt, sealDeliveryReceipt } from "@/lib/sms/kappa-delivery-receipt";
import { emailNote } from "@/lib/sms/kappa-email-outcome";
import { noteUncheckedInbound, recoverInboundTexts } from "@/lib/sms/inbound-recovery";
import { answerWaitingReviews, recordSimulatedReview, type SimulatedReviewForm, type SimulatedSubmission } from "@/lib/sms/kappa-carrier-review";
import {
  isSyntheticSender,
  onSyntheticKappa,
  simulatedMessageSid,
  simulateMissedTexts,
  simulatedWebhookRequest,
  simulateTexts,
  type SimulatedCarrier,
  type SimulatedText,
} from "@/lib/sms/kappa-simulation";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { withinSmsSendingHours } from "@/lib/sms/reminder-quiet-hours";
import {
  send24hReminderSmsToClient,
  send2hReminderSmsToClient,
  sendBookingConfirmationSmsToClient,
} from "@/lib/sms/send-appointment";
import { readOwnStudioSmsSender } from "@/lib/sms/sender-status";
import { decideSharedNumberRequest, readSharedNumberRequest } from "@/lib/sms/shared-number-setup";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { notifyTextingNeedsChanges, notifyTextingReady } from "@/lib/sms/texting-ready-notice";
import { readStudioSettings } from "@/lib/studio/settings";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { COMPOSER_FIELD_NAMES, DEFAULT_BOOKING_WINDOW_DAYS } from "@/lib/waitlist/b4-invitation-draft";
import { invitationNoticeFor } from "@/lib/waitlist/invite-to-book-contract";
import { waitlistSmsEligibilitySkip } from "@/lib/waitlist/prospect-sms-consent";
import { simulatedSkipMessage, twimlReply, type SimulatedDelivery, type SimulatedTextKind, type SimulatorResult } from "./simulator-copy";

const PAGE = "/settings/integrations/text-messaging";
const SUBMISSIONS: readonly SimulatedSubmission[] = ["complete", "missing_detail"];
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
    .select("id, phone, email, sms_consent_at, sms_opted_out_at, sms_opt_out_source")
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

async function ownPhone(owner: SimulatorOwner): Promise<string | null> {
  const read = await readOwnStudioSmsSender(owner.session, owner.studio.id);
  return read.ok ? (read.sender?.phone_number ?? null) : null;
}

export async function submitSimulatedReviewAction(form: SimulatedReviewForm, submission: SimulatedSubmission): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner || !FORMS.includes(form) || !SUBMISSIONS.includes(submission)) return REFUSED;
  const recorded = await recordSimulatedReview({ admin: owner.admin, studioId: owner.studio.id, senderPhone: await ownPhone(owner), form, review: "Pending", submission });
  revalidatePath(PAGE);
  return recorded
    ? { ok: true, message: "Sent to the made-up carrier." }
    : { ok: false, message: "The request was not recorded. Reload and try again." };
}

export async function checkSimulatedAnswerAction(): Promise<{ answered: boolean }> {
  const owner = await simulatorOwner();
  if (!owner) return { answered: false };
  const answered = await answerWaitingReviews({ admin: owner.admin, studioId: owner.studio.id, senderPhone: await ownPhone(owner), now: new Date() });
  if (answered) {
    after(() => sendTextingEmails({ studioId: owner.studio.id, reminders: false }));
    revalidatePath(PAGE);
  }
  return { answered };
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

function sentText(studioId: string, text: SimulatedText | undefined): Pick<SimulatorResult, "message" | "body" | "receipt" | "account"> {
  return { message: "Simulated. No real text was sent.", account: text?.account, body: text?.body, receipt: text && sealDeliveryReceipt(studioId, text) };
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
  const reminder = input.kind === "reminder_24h" ? "24h" : input.kind === "reminder_2h" ? "2h" : null;
  const choices = reminder ? await loadReminderChoices(admin, studio.id, visit.client.id) : null;
  if (reminder && !choices) return { ok: false, message: "This client's reminder choices could not be read. Reload and try again." };
  if (reminder && !choices?.[`sms_${reminder}`]) return { ok: false, message: simulatedSkipMessage("reminder_choice_off") };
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
  const note = emailNote({
    studio, kind: input.kind, hasEmail: Boolean(visit.client.email), wantsEmail: reminder ? choices?.[`email_${reminder}`] === true : true, outcome,
  });
  if (outcome.ok) return { ok: true, note, ...sentText(studio.id, texts.at(-1)) };
  if (outcome.skipped) return { ok: false, note, message: simulatedSkipMessage(outcome.reason) };
  return {
    ok: false,
    note,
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
    simulatedWebhookRequest(text.account, `/api/twilio/message-status?m=${text.ledgerId}`, {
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
  if (!from || !sender.ok || !isSyntheticSender(sender.senderE164)) {
    return { ok: false, message: "This needs a client with a mobile number and an approved test number." };
  }
  const response = await receiveInboundText(
    simulatedWebhookRequest(sender.account, "/api/twilio/inbound-sms", { From: from, To: sender.senderE164, Body: reply, MessageSid: simulatedMessageSid() }),
  );
  if (!response.ok) return { ok: false, message: "The reply was not recorded. Try again." };
  return { ok: true, message: `Recorded: the client replied ${reply}.`, body: twimlReply(await response.text()) ?? undefined };
}

const MISSED = ["STOP", "START"] as const;
const MISSED_MS_AGO = 2 * 60_000;
const RECOVERY_BUDGET_MS = 10_000;

// Constraint: this runs the same recovery as the scheduled job, against a made-up list in place of Twilio's.
export async function simulateMissedReplyAction(appointmentId: string, reply: (typeof MISSED)[number]): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner || !MISSED.includes(reply)) return REFUSED;
  const visit = await readVisit(owner, appointmentId);
  const from = normalizePhoneForSms(visit?.client.phone ?? null);
  const sender = await resolveStudioSmsSender(owner.admin, owner.studio.id);
  if (!from || !sender.ok || sender.account.owner !== "hone" || !isSyntheticSender(sender.senderE164)) {
    return { ok: false, message: "This needs a client with a mobile number and a studio with its own approved test number." };
  }
  await noteUncheckedInbound(sender.account.accountSid);
  const text = { messageSid: simulatedMessageSid(), from, to: sender.senderE164, body: reply, sentAt: Date.now() - MISSED_MS_AGO };
  const { origin } = new URL(simulatedWebhookRequest(sender.account, "/", {}).url);
  const run = await simulateMissedTexts([text], () => recoverInboundTexts(owner.admin, { deliver: receiveInboundText, origin, budgetMs: RECOVERY_BUDGET_MS }));
  if (reply === "STOP" && run.recovered === 1) return { ok: true, message: "Recovered: the missed STOP is recorded. The client got no reply, and an operator is told." };
  if (reply === "START" && run.startsLeft === 1) return { ok: true, message: "Found, not applied: a missed START never turns texts back on. The client has to text START again, and an operator is told." };
  return { ok: false, message: "The missed text was not recovered. Reload and try again." };
}

// Security: the shared number answers for every studio on it, so only the verdict comes back, never the studio.
async function anotherStudioOnTheSharedNumber({ admin, studio }: SimulatorOwner): Promise<{ id: string; senderE164: string } | null> {
  const listed = await admin.from("studio_payment_jurisdictions").select("studio_id").eq("payment_country", "CA").neq("studio_id", studio.id).limit(50);
  for (const { studio_id: id } of listed.data ?? []) {
    const sender = await resolveStudioSmsSender(admin, id);
    if (sender.ok && sender.source === "shared") return { id, senderE164: sender.senderE164 };
  }
  return null;
}

export async function checkStopReachAction(appointmentId: string): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner) return REFUSED;
  const visit = await readVisit(owner, appointmentId);
  const phone = normalizePhoneForSms(visit?.client.phone ?? null);
  const sender = await resolveStudioSmsSender(owner.admin, owner.studio.id);
  if (!phone || !sender.ok) return { ok: false, message: "This needs a client with a mobile number and an approved test number." };
  const here = await readSmsPermissionFacts(owner.admin, owner.studio.id, phone);
  const other = await anotherStudioOnTheSharedNumber(owner);
  const there = other ? await readSmsPermissionFacts(owner.admin, other.id, phone) : null;
  if (!here.ok || (there && !there.ok)) return { ok: false, message: "The STOP record could not be read. Try again." };
  if (!stopBlocks(here.facts.keywords, sender.senderE164)) {
    return { ok: false, message: "This client has not replied STOP to your number, or has since replied START. Choose Reply STOP first." };
  }
  if (!other || !there?.ok) return { ok: false, message: "No other test studio uses the shared number yet, so there is nothing to compare." };
  return stopBlocks(there.facts.keywords, other.senderE164)
    ? { ok: true, message: "Checked: another studio on Hone's shared number cannot text this phone either." }
    : { ok: true, message: "Checked: the STOP stays with your number. Another studio on Hone's shared number is not affected." };
}

type WaitingPerson = { id: string; name: string | null; phone: string | null; sms_consent_at: string | null; sms_opted_out_at: string | null };

async function invitationTextRefusal({ admin, studio }: SimulatorOwner, person: WaitingPerson): Promise<string | null> {
  const settings = await readStudioSettings(admin, studio.id, ["send_waitlist_invitation_sms"]);
  if (!settings?.send_waitlist_invitation_sms) return "waitlist_texts_off";
  const to = normalizePhoneForSms(person.phone);
  if (!to || waitlistSmsEligibilitySkip(person) === "no_consent") return "waitlist_no_consent";
  const sender = await resolveStudioSmsSender(admin, studio.id);
  if (!sender.ok) return "no_approved_sender";
  if (!withinSmsSendingHours(studio.timezone, Date.now())) return "quiet_hours";
  return (await isSmsDestinationBlocked(admin, { studioId: studio.id, to, sender })) ? "destination_blocked" : null;
}

const TEXT_WAIT_MS = 6_000;
const TEXT_POLL_MS = 200;

export async function inviteNextWaitlistPersonAction(): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner) return REFUSED;
  const { session, studio } = owner;
  const waiting = await session
    .from("new_client_waitlist_entries")
    .select("id, name, phone, sms_consent_at, sms_opted_out_at")
    .eq("studio_id", studio.id)
    .eq("status", "waiting")
    .order("joined_at", { ascending: true })
    .limit(1);
  const services = await session.from("services").select("id, name, modality, active").eq("studio_id", studio.id).eq("active", true);
  if (waiting.error || services.error) return { ok: false, message: "Your waitlist could not be read. Reload and try again." };
  const person: WaitingPerson | undefined = waiting.data[0];
  const service = services.data.find((candidate) => isBookableByNewClient(candidate));
  if (!person) return { ok: false, message: "Nobody is waiting. Join your waitlist from its public page, then come back here." };
  if (!service) return { ok: false, message: "Add an active consultation service first. Waitlist invitations are for consultations." };

  const refusal = await invitationTextRefusal(owner, person);
  const form = new FormData();
  form.set(COMPOSER_FIELD_NAMES.entryId, person.id);
  form.set(COMPOSER_FIELD_NAMES.serviceId, service.id);
  form.set(COMPOSER_FIELD_NAMES.windowDays, String(DEFAULT_BOOKING_WINDOW_DAYS));
  form.set(COMPOSER_FIELD_NAMES.allowedDaysPreset, "every");
  form.set(COMPOSER_FIELD_NAMES.allowBeyondEstimate, "true");
  const { outcome: invited, texts } = await simulateTexts("accepts", () => inviteToBookAction(form));
  if (invited.outcome?.state !== "committed") {
    return { ok: false, message: invitationNoticeFor(invited.outcome, invited.outcome === null ? invited.reason : undefined).message };
  }
  const note = "Email: the invitation goes by email whether or not the text does.";
  const who = person.name ?? "the next person";
  if (refusal) return { ok: false, note, message: `Invited ${who}. ${simulatedSkipMessage(refusal)}` };
  // Constraint: Hone texts an invitation just after it answers, so wait here for that text.
  for (let waited = 0; texts.length === 0 && waited < TEXT_WAIT_MS; waited += TEXT_POLL_MS) await new Promise((resolve) => setTimeout(resolve, TEXT_POLL_MS));
  const text = texts.at(-1);
  if (!text) return { ok: false, note, message: `Invited ${who}, but the text was not sent. An earlier STOP or their own email-only choice can stop it.` };
  return { ok: true, note, ...sentText(studio.id, text), message: `Invited ${who}. No real text was sent.` };
}

const SIMULATED_DECLINE = "Simulated decline: check your studio name and support contact, then ask again.";

export async function answerSharedNumberReviewAction(answer: "approved" | "declined"): Promise<SimulatorResult> {
  const owner = await simulatorOwner();
  if (!owner || (answer !== "approved" && answer !== "declined")) return REFUSED;
  const request = await readSharedNumberRequest(owner.admin, owner.studio.id);
  if (request.state.kind !== "awaiting_approval" || !request.requestId) {
    return { ok: false, message: "No request is waiting for an answer. Reload and try again." };
  }
  const result = await decideSharedNumberRequest(owner.admin, {
    requestId: request.requestId,
    decidedBy: "synthetic-kappa-simulator",
    ...(answer === "approved" ? { decision: "approved" } : { decision: "declined", reason: SIMULATED_DECLINE }),
  });
  if (result === "approved") await notifyTextingReady({ admin: owner.admin, studioId: owner.studio.id, approvalId: request.requestId });
  if (result === "declined") await notifyTextingNeedsChanges({ studioId: owner.studio.id, decisionId: request.requestId });
  revalidatePath(PAGE);
  if (result === "no_shared_number") return { ok: false, message: "Not approved. There is no shared number for this studio." };
  if (result !== answer) return { ok: false, message: "The simulated answer was not recorded. Reload and try again." };
  return { ok: true, message: answer === "approved" ? "Recorded: approved. This test studio can use the shared number." : "Recorded: declined. You can correct the details and ask again." };
}
