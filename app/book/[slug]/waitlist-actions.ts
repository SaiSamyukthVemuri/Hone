"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { getStudioBySlug } from "@/lib/booking/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readClientAvailability } from "@/lib/sms/client-sms-availability";
import {
  getNewClientAdmissionMode,
  newClientAdmissionLegacyBridgeWaitlist,
  newClientMayJoinWaitlist,
} from "@/lib/booking/new-client-admission";
import { newClientWaitlistCommitIsDurable } from "@/lib/booking/new-client-waitlist-durability-bridge";
import {
  validateWaitlistSmsAnswer,
  validateWaitlistSubmission,
  NEW_CLIENT_WAITLIST_SUBMIT_FAILED,
  NEW_CLIENT_WAITLIST_SUBMIT_UNCONFIRMED,
  WAITLIST_SLUG_MAX,
  type NewClientWaitlistResult,
  type WaitlistSubmission,
} from "@/lib/booking/new-client-waitlist";
import {
  SMS_CONSENT_ANSWER_FIELD,
  parseSmsConsentAnswer,
} from "@/lib/waitlist/prospect-sms-consent";
import { limitNewClientBookingWaitlist, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { sendWaitlistEmailIdempotent } from "@/lib/email/new-client-waitlist-send";
import {
  resolveReplyTo,
  studioClientContactEmail,
} from "@/lib/email/studio-identity";
import {
  buildNewClientWaitlistClientEmail,
  buildNewClientWaitlistStudioEmail,
} from "@/lib/email/templates/new-client-waitlist";
import { hashFingerprint } from "@/lib/portal/tokens";
import { waitlistJoinReference } from "@/lib/email/waitlist-reference";
import { sendWaitlistJoinAckSms } from "@/lib/waitlist/delivery/join-ack-sms";
import { offerWaitlistReconsentLink } from "@/lib/waitlist/sms-reconsent";
import { recordOpsAlert } from "@/lib/ops/alerts";
import type { Studio } from "@/lib/types/database";
import { failureCode } from "@/lib/logging/error-class";


export type { NewClientWaitlistResult };

const COMMAND_NOT_DEPLOYED_CODES: ReadonlySet<string> = new Set([
  "42883",
  "PGRST202",
]);

function databaseAnsweredDefinitively(code: string): boolean {
  if (code.length === 0) return false;
  if (/^08/.test(code)) return false;
  return true;
}

function trimmed(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function schedulePostResponse(work: () => Promise<void>): void {
  try {
    after(work);
  } catch {
    void work();
  }
}

function logWaitlistEvent(
  event: string,
  detail: Record<string, string | number | boolean | null>,
): void {
  console.error(
    JSON.stringify({ event, ...detail, timestamp: new Date().toISOString() }),
  );
}

function studioNotificationRecipient(studio: Studio): string | null {
  const owner = studio.owner_email?.trim() ?? "";
  if (owner.length === 0 || !owner.includes("@")) return null;
  return owner;
}

async function sendClientAcknowledgement(
  studio: Studio,
  submission: WaitlistSubmission,
  emailFingerprint: string | null,
  eventScope: string | null = null,
  textsReconsentUrl: string | null = null,
  noticeAdmin?: ReturnType<typeof createAdminClient>,
): Promise<void> {
  try {
    const clientEmail = buildNewClientWaitlistClientEmail({
      studioName: studio.name,
      name: submission.name,
      joinReference: waitlistJoinReference(eventScope, submission),
      textsReconsentUrl,
    });
    const clientSend = await sendWaitlistEmailIdempotent({
      notice: noticeAdmin ? { admin: noticeAdmin, purpose: "waitlist_join_acknowledgement" } : undefined,
      studioIdentity: {
        displayName: studio.name,
        replyTo: resolveReplyTo(studioClientContactEmail(studio)),
      },
      namespace: "client",
      studioId: studio.id,
      eventScope,
      to: submission.email,
      subject: clientEmail.subject,
      html: clientEmail.html,
      text: clientEmail.text,
    });
    if (clientSend.status !== "accepted") {
      logWaitlistEvent("new_client_waitlist_client_email_not_accepted", {
        studioId: studio.id,
        status: clientSend.status,
        emailFingerprint,
      });
    }
  } catch {
    logWaitlistEvent("new_client_waitlist_client_email_threw", {
      studioId: studio.id,
      emailFingerprint,
    });
  }
}

async function deliverJoinAckSms(
  admin: ReturnType<typeof createAdminClient>,
  studio: Studio,
  entryId: string,
): Promise<void> {
  try {
    await sendWaitlistJoinAckSms({
      admin,
      studio: { id: studio.id, name: studio.name },
      entryId,
    });
  } catch {
    logWaitlistEvent("new_client_waitlist_join_ack_sms_threw", { studioId: studio.id });
    await recordOpsAlert({
      severity: "warning",
      event: "sms_send_failed",
      message:
        "A waitlist join acknowledgement text failed with an unexpected error and may not have been sent; the person is on the waitlist and their acknowledgement email is unaffected.",
      studioId: studio.id,
      route: "app/book/[slug]/waitlist-actions",
      safeDetails: { purpose: "waitlist_join_acknowledgement", shape: "threw" },
    });
  }
}

async function submitToDurableWaitlist(
  studio: Studio,
  submission: WaitlistSubmission,
  emailFingerprint: string | null,
  requestedSms: boolean,
): Promise<NewClientWaitlistResult> {
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    logWaitlistEvent("new_client_waitlist_admin_client_unavailable", {
      studioId: studio.id,
    });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }

  const smsConsent = requestedSms && await readClientAvailability(admin, studio.id) === "ordinary";
  let commandResult: string | null = null;
  let entryId: string | null = null;
  try {
    const { data, error } = await admin.rpc("join_new_client_waitlist_with_phone_and_sms_answer", {
      p_studio_id: studio.id,
      p_name: submission.name,
      p_email: submission.email,
      p_phone: submission.phone,
      p_legacy_bridge_waitlist: newClientAdmissionLegacyBridgeWaitlist(studio.slug),
      p_sms_consent: smsConsent,
    });
    if (error) {
      const code = typeof error.code === "string" ? error.code : "";
      const definite = databaseAnsweredDefinitively(code);
      logWaitlistEvent(
        COMMAND_NOT_DEPLOYED_CODES.has(code)
          ? "new_client_waitlist_command_not_deployed"
          : "new_client_waitlist_command_failed",
        {
          studioId: studio.id,
          code: code || "none",
          outcome: definite ? "definite" : "in_doubt",
          emailFingerprint,
        },
      );
      return {
        ok: false,
        error: definite
          ? NEW_CLIENT_WAITLIST_SUBMIT_FAILED
          : NEW_CLIENT_WAITLIST_SUBMIT_UNCONFIRMED,
      };
    }
    const row = Array.isArray(data) ? data[0] : data;
    commandResult = (row?.result as string | undefined) ?? null;
    entryId = typeof row?.entry_id === "string" ? row.entry_id : null;
  } catch {
    logWaitlistEvent("new_client_waitlist_command_threw", {
      studioId: studio.id,
      emailFingerprint,
    });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_UNCONFIRMED };
  }

  if (commandResult === "already_waiting") {
    logWaitlistEvent("new_client_waitlist_duplicate_submission", {
      studioId: studio.id,
    });
    return { ok: true };
  }

  if (commandResult !== "created") {
    logWaitlistEvent("new_client_waitlist_command_refused", {
      studioId: studio.id,
      result: failureCode(null, commandResult, "none"),
    });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }

  schedulePostResponse(async () => {
    const joinAckText =
      smsConsent && entryId ? deliverJoinAckSms(admin, studio, entryId) : null;

    let notification: "sent" | "unconfirmed" = "unconfirmed";
    const recipient = studioNotificationRecipient(studio);
    if (!recipient) {
      logWaitlistEvent("new_client_waitlist_no_studio_recipient", {
        studioId: studio.id,
      });
    } else {
      try {
        const studioEmail = buildNewClientWaitlistStudioEmail({
          studioName: studio.name,
          name: submission.name,
          email: submission.email,
          phone: submission.phone,
          joinReference: waitlistJoinReference(entryId, submission),
        });
        const studioSend = await sendWaitlistEmailIdempotent({
          namespace: "studio",
          studioId: studio.id,
          eventScope: entryId,
          to: recipient,
          subject: studioEmail.subject,
          html: studioEmail.html,
          text: studioEmail.text,
        });
        if (studioSend.status === "accepted") {
          notification = "sent";
        } else {
          logWaitlistEvent("new_client_waitlist_studio_email_not_accepted", {
            studioId: studio.id,
            status: studioSend.status,
            detail:
              studioSend.status === "ambiguous" ? studioSend.reason : studioSend.code,
            emailFingerprint,
          });
        }
      } catch {
        logWaitlistEvent("new_client_waitlist_studio_email_threw", {
          studioId: studio.id,
          emailFingerprint,
        });
      }
    }

    const textsReconsentUrl =
      smsConsent && entryId ? await offerWaitlistReconsentLink(admin, { studioId: studio.id, entryId }, new Date()) : null;
    await sendClientAcknowledgement(studio, submission, emailFingerprint, entryId, textsReconsentUrl, admin);

    logWaitlistEvent("new_client_waitlist_joined", {
      studioId: studio.id,
      notification,
    });

    if (joinAckText) await joinAckText;
  });

  return { ok: true };
}

async function submitViaStudioNotification(
  studio: Studio,
  submission: WaitlistSubmission,
  emailFingerprint: string | null,
): Promise<NewClientWaitlistResult> {
  const recipient = studioNotificationRecipient(studio);
  if (!recipient) {
    logWaitlistEvent("new_client_waitlist_no_studio_recipient", {
      studioId: studio.id,
    });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }

  const studioEmail = buildNewClientWaitlistStudioEmail({
    studioName: studio.name,
    name: submission.name,
    email: submission.email,
    phone: submission.phone,
    joinReference: waitlistJoinReference(null, submission),
  });
  const admissionAtCommit = await getNewClientAdmissionMode(studio);
  if (!newClientMayJoinWaitlist(admissionAtCommit)) {
    logWaitlistEvent("new_client_waitlist_admission_changed_before_send", {
      studioId: studio.id,
      emailFingerprint,
    });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }

  const studioSend = await sendWaitlistEmailIdempotent({
    namespace: "studio",
    studioId: studio.id,
    to: recipient,
    subject: studioEmail.subject,
    html: studioEmail.html,
    text: studioEmail.text,
  });

  if (studioSend.status === "ambiguous") {
    logWaitlistEvent("new_client_waitlist_studio_email_unconfirmed", {
      studioId: studio.id,
      reason: studioSend.reason,
      emailFingerprint,
    });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_UNCONFIRMED };
  }
  if (studioSend.status !== "accepted") {
    logWaitlistEvent("new_client_waitlist_studio_email_rejected", {
      studioId: studio.id,
      code: studioSend.code,
      emailFingerprint,
    });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }

  await sendClientAcknowledgement(studio, submission, emailFingerprint);
  return { ok: true };
}

export async function submitNewClientBookingWaitlistAction(
  formData: FormData,
): Promise<NewClientWaitlistResult> {
  const slug = trimmed(formData.get("slug"));

  const validated = validateWaitlistSubmission({
    name: trimmed(formData.get("name")),
    email: trimmed(formData.get("email")),
    phone: trimmed(formData.get("phone")) || null,
  });
  if (!validated.ok) return { ok: false, error: validated.error };

  const smsAnswer = validateWaitlistSmsAnswer({
    answer: parseSmsConsentAnswer(formData.get(SMS_CONSENT_ANSWER_FIELD)),
    phone: validated.value.phone,
  });
  if (!smsAnswer.ok) return { ok: false, error: smsAnswer.error };

  if (!slug || slug.length > WAITLIST_SLUG_MAX) {
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }
  const submission = validated.value;
  const emailFingerprint = hashFingerprint(submission.email);

  let studio: Studio | null = null;
  try {
    studio = await getStudioBySlug(slug);
  } catch {
    logWaitlistEvent("new_client_waitlist_studio_lookup_failed", { slug });
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }
  if (!studio) return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };

  const admission = await getNewClientAdmissionMode(studio);
  if (!newClientMayJoinWaitlist(admission)) {
    return { ok: false, error: NEW_CLIENT_WAITLIST_SUBMIT_FAILED };
  }

  const gate = await limitNewClientBookingWaitlist({
    headers: await headers(),
    studioId: studio.id,
    email: submission.email,
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  if (newClientWaitlistCommitIsDurable(admission, studio.slug)) {
    return submitToDurableWaitlist(studio, submission, emailFingerprint, smsAnswer.smsConsent);
  }
  return submitViaStudioNotification(studio, submission, emailFingerprint);
}
