"use server";

import { matchesSubmission, submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { limitPractitionerClientEmail } from "@/lib/rate-limit/public";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import {
  resolveReplyTo,
  studioClientContactEmail,
} from "@/lib/email/studio-identity";
import { buildPortalMessageNotificationEmail } from "@/lib/email/templates/portal-message-notification";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { safeLog } from "@/lib/logging/safe-log";
import { dbErrorCode } from "@/lib/logging/error-class";
import { studioPortalAccess } from "@/lib/portal/portal-access-gate";
import { clientPortalDisabledMessage } from "@/lib/booking/client-self-service-policy";

const SUBJECT_MIN = 1;
const SUBJECT_MAX = 160;
const BODY_MIN = 1;
const BODY_MAX = 5000;

function shortError(message: string | null | undefined): string {
  const trimmed = (message ?? "").trim().replace(/\s+/g, " ");
  const safe = trimmed.length > 0 ? trimmed : "Email send failed";
  return safe.length > 200 ? `${safe.slice(0, 197)}...` : safe;
}

export type CreatePortalMessageResult =
  | { ok: true; messageId: string; emailSent: boolean }
  | { ok: false; error: string };

export async function createPortalMessageAction(
  formData: FormData,
): Promise<CreatePortalMessageResult> {
  const clientId = formDataStr(formData, "client_id");
  const subject = formDataStr(formData, "subject");
  const body = formDataStr(formData, "body");

  if (!clientId) return { ok: false, error: "Missing client id." };
  if (subject.length < SUBJECT_MIN) {
    return { ok: false, error: "Subject is required." };
  }
  if (subject.length > SUBJECT_MAX) {
    return {
      ok: false,
      error: `Subject must be ${SUBJECT_MAX} characters or fewer.`,
    };
  }
  if (body.length < BODY_MIN) {
    return { ok: false, error: "Message body is required." };
  }
  if (body.length > BODY_MAX) {
    return {
      ok: false,
      error: `Message body must be ${BODY_MAX} characters or fewer.`,
    };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot send messages." };
  }
  const messageRl = await limitPractitionerClientEmail({
    action: "portal_message",
    practitionerId: practitioner.id,
    clientId,
  });
  if (!messageRl.allowed) {
    return {
      ok: false,
      error: "Too many messages sent to this client recently. Please try again later.",
    };
  }

  const admin = createAdminClient();

  const access = await studioPortalAccess(admin, studio.id);
  if (!access.allowed) {
    return {
      ok: false,
      error: access.studioName
        ? clientPortalDisabledMessage(access.studioName)
        : "Client portal access is off for this studio, or could not be confirmed. No message was sent.",
    };
  }

  const { data: client, error: clientErr } = await admin
    .from("clients")
    .select("id, name, email, archived_at")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (clientErr) {
    safeLog.error(
      JSON.stringify({
        event: "portal_message_client_lookup_failed",
        code: dbErrorCode(clientErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't load client. Please try again." };
  }
  if (!client) return { ok: false, error: "Client not found." };
  if (client.archived_at != null) {
    return {
      ok: false,
      error: "Archived clients cannot receive portal messages.",
    };
  }

  const id = submissionId(formData, "portal-message", studio.id, practitioner.id);
  if (!id) return SUBMISSION_REQUIRED;
  const { data: created, error: insertErr } = await admin
    .from("client_portal_messages")
    .insert({
      id,
      studio_id: studio.id,
      client_id: clientId,
      created_by_practitioner_id: practitioner.id,
      subject,
      body,
      status: "published",
    })
    .select("id")
    .single();
  if (insertErr?.code === "23505") {
    const { data: existing, error: lookupError } = await admin.from("client_portal_messages")
      .select("id, notification_email_sent_at, subject, body").eq("id", id).eq("studio_id", studio.id)
      .eq("client_id", clientId).eq("created_by_practitioner_id", practitioner.id).maybeSingle();
    if (!lookupError && existing && !matchesSubmission(existing, { subject, body })) return SUBMISSION_CONFLICT;
    if (!lookupError && existing) return { ok: true, messageId: existing.id, emailSent: Boolean(existing.notification_email_sent_at) };
  }
  if (insertErr || !created) {
    safeLog.error(
      JSON.stringify({
        event: "portal_message_insert_failed",
        code: dbErrorCode(insertErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't save the message. Please try again." };
  }

  let emailSent = false;
  let emailErrorString: string | null = null;
  if (!client.email) {
    emailErrorString = "No email on file";
  } else {
    const portalLoginUrl =
      `${getRequiredAppOrigin()}/portal/login?studio=${encodeURIComponent(studio.slug)}`;
    const tmpl = buildPortalMessageNotificationEmail({
      studioName: studio.name,
      portalLoginUrl,
    });
    const sendResult = await sendEmailSafely({
      studioIdentity: {
        displayName: studio.name,
        replyTo: resolveReplyTo(studioClientContactEmail(studio)),
      },
      to: client.email,
      subject: tmpl.subject,
      html: tmpl.html,
      text: tmpl.text,
    });
    if (sendResult.ok) {
      emailSent = true;
    } else {
      emailErrorString = shortError(sendResult.error);
      safeLog.error(
        JSON.stringify({
          event: "portal_message_email_send_failed",
          messageId: created.id,
          retryable: sendResult.retryable,
          error: sendResult.error,
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }

  const updatePayload = emailSent
    ? {
        notification_email_sent_at: new Date().toISOString(),
        notification_email_error: null,
      }
    : {
        notification_email_sent_at: null,
        notification_email_error: emailErrorString,
      };
  const { error: stampErr } = await admin
    .from("client_portal_messages")
    .update(updatePayload)
    .eq("id", created.id)
    .eq("studio_id", studio.id);
  if (stampErr) {
    safeLog.error(
      JSON.stringify({
        event: "portal_message_notification_stamp_failed",
        messageId: created.id,
        code: dbErrorCode(stampErr),
        timestamp: new Date().toISOString(),
      }),
    );
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true, messageId: created.id, emailSent };
}

export async function markPortalReplySeenAction(
  formData: FormData,
): Promise<void> {
  const replyId = (formData.get("reply_id") ?? "").toString().trim();
  const clientId = (formData.get("client_id") ?? "").toString().trim();
  if (!replyId || !clientId) return;

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return;

  const admin = createAdminClient();
  const { error } = await admin
    .from("client_portal_message_replies")
    .update({ practitioner_seen_at: new Date().toISOString() })
    .eq("id", replyId)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId)
    .is("practitioner_seen_at", null);
  if (error) {
    safeLog.error(
      JSON.stringify({
        event: "portal_reply_mark_seen_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return;
  }

  revalidatePath(`/clients/${clientId}`);
}

export type ArchivePortalMessageResult =
  | { ok: true }
  | { ok: false; error: string };

export async function archivePortalMessageAction(
  formData: FormData,
): Promise<ArchivePortalMessageResult> {
  const clientId = formDataStr(formData, "client_id");
  const messageId = formDataStr(formData, "message_id");
  if (!clientId) return { ok: false, error: "Missing client id." };
  if (!messageId) return { ok: false, error: "Missing message id." };

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return {
      ok: false,
      error: "Inactive practitioners cannot archive messages.",
    };
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("client_portal_messages")
    .update({
      archived_at: new Date().toISOString(),
      status: "archived",
    })
    .eq("id", messageId)
    .eq("studio_id", studio.id)
    .eq("client_id", clientId)
    .is("archived_at", null);
  if (error) {
    safeLog.error(
      JSON.stringify({
        event: "portal_message_archive_failed",
        messageId,
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't archive the message." };
  }

  revalidatePath(`/clients/${clientId}`);
  return { ok: true };
}

function formDataStr(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}
