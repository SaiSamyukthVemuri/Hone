"use server";

import { matchesSubmission, submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPortalSession } from "@/lib/portal/session";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { postcareContactEmail } from "@/lib/email/send-appointment";
import { buildPortalReplyNotificationEmail } from "@/lib/email/templates/portal-reply-notification";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";

const REPLY_BODY_MIN = 1;
const REPLY_BODY_MAX = 5000;

function shortReplyError(message: string | null | undefined): string {
  const trimmed = (message ?? "").trim().replace(/\s+/g, " ");
  const safe = trimmed.length > 0 ? trimmed : "Email send failed";
  return safe.length > 200 ? `${safe.slice(0, 197)}...` : safe;
}

export async function markPortalMessageReviewedAction(
  formData: FormData,
): Promise<ActionResult> {
  const messageId = (formData.get("message_id") ?? "").toString().trim();
  if (!messageId) return actionFailed("Reload the page and try again.");

  const session = await getCurrentPortalSession();
  if (!session) return actionFailed("Your session has ended. Reload the page and try again.");

  const admin = createAdminClient();
  const { error } = await admin
    .from("client_portal_messages")
    .update({ client_reviewed_at: new Date().toISOString() })
    .eq("id", messageId)
    .eq("studio_id", session.studioId)
    .eq("client_id", session.clientId)
    .eq("status", "published")
    .is("archived_at", null)
    .is("client_reviewed_at", null);
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_message_mark_reviewed_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return actionFailed("Could not mark this message as reviewed. Try again.");
  }

  revalidatePath("/portal");
  return ACTION_OK;
}

export type CreatePortalReplyResult =
  | { ok: true; replyId: string; emailSent: boolean }
  | { ok: false; error: string };

export async function createPortalMessageReplyAction(
  formData: FormData,
): Promise<CreatePortalReplyResult> {
  const messageId = (formData.get("message_id") ?? "").toString().trim();
  const body = (formData.get("body") ?? "").toString().trim();

  if (!messageId) return { ok: false, error: "Missing message reference." };
  if (body.length < REPLY_BODY_MIN) {
    return { ok: false, error: "Reply text is required." };
  }
  if (body.length > REPLY_BODY_MAX) {
    return {
      ok: false,
      error: `Reply must be ${REPLY_BODY_MAX} characters or fewer.`,
    };
  }

  const session = await getCurrentPortalSession();
  if (!session) {
    return { ok: false, error: "Your portal session has expired." };
  }

  const admin = createAdminClient();

  const { data: client, error: clientErr } = await admin
    .from("clients")
    .select("id, archived_at")
    .eq("id", session.clientId)
    .eq("studio_id", session.studioId)
    .maybeSingle();
  if (clientErr) {
    console.error(
      JSON.stringify({
        event: "portal_reply_client_lookup_failed",
        code: dbErrorCode(clientErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't post your reply. Please try again." };
  }
  if (!client || client.archived_at != null) {
    return { ok: false, error: "This conversation is no longer available." };
  }

  const { data: parent, error: parentErr } = await admin
    .from("client_portal_messages")
    .select("id, studio_id, client_id, subject")
    .eq("id", messageId)
    .eq("studio_id", session.studioId)
    .eq("client_id", session.clientId)
    .eq("status", "published")
    .is("archived_at", null)
    .maybeSingle();
  if (parentErr) {
    console.error(
      JSON.stringify({
        event: "portal_reply_parent_lookup_failed",
        code: dbErrorCode(parentErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't post your reply. Please try again." };
  }
  if (!parent) {
    return { ok: false, error: "This conversation is no longer available." };
  }

  const id = submissionId(formData, "portal-reply", session.studioId, session.clientId);
  if (!id) return SUBMISSION_REQUIRED;
  const { data: created, error: insertErr } = await admin
    .from("client_portal_message_replies")
    .insert({
      id,
      studio_id: session.studioId,
      client_id: session.clientId,
      message_id: parent.id,
      body,
      created_by: "client",
    })
    .select("id")
    .single();
  if (insertErr?.code === "23505") {
    const { data: existing, error: lookupError } = await admin.from("client_portal_message_replies")
      .select("id, notification_email_sent_at, body").eq("id", id).eq("studio_id", session.studioId)
      .eq("client_id", session.clientId).eq("message_id", parent.id).maybeSingle();
    if (!lookupError && existing && !matchesSubmission(existing, { body })) return SUBMISSION_CONFLICT;
    if (!lookupError && existing) return { ok: true, replyId: existing.id, emailSent: Boolean(existing.notification_email_sent_at) };
  }
  if (insertErr || !created) {
    console.error(
      JSON.stringify({
        event: "portal_reply_insert_failed",
        code: dbErrorCode(insertErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't post your reply. Please try again." };
  }

  let emailSent = false;
  let emailErrorString: string | null = null;

  const { data: studio, error: studioErr } = await admin
    .from("studios")
    .select("name, postcare_contact_email, owner_email")
    .eq("id", session.studioId)
    .maybeSingle();
  if (studioErr || !studio) {
    emailErrorString = shortReplyError(studioErr?.message ?? "Studio missing");
    console.error(
      JSON.stringify({
        event: "portal_reply_studio_lookup_failed",
        code: dbErrorCode(studioErr),
        timestamp: new Date().toISOString(),
      }),
    );
  } else {
    let recipient = postcareContactEmail({
      postcare_contact_email: studio.postcare_contact_email,
      owner_email: studio.owner_email,
    });
    if (!recipient) {
      const { data: parentAuthor } = await admin
        .from("client_portal_messages")
        .select("created_by_practitioner_id")
        .eq("id", parent.id)
        .maybeSingle();
      if (parentAuthor?.created_by_practitioner_id) {
        const { data: practitioner } = await admin
          .from("practitioners")
          .select("email")
          .eq("id", parentAuthor.created_by_practitioner_id)
          .maybeSingle();
        const practEmail = practitioner?.email?.trim();
        if (practEmail && practEmail.length > 0) {
          recipient = practEmail;
        }
      }
    }

    if (!recipient) {
      emailErrorString = "No studio email on file";
    } else {
      const clientProfileUrl =
        `${getRequiredAppOrigin()}/clients/${encodeURIComponent(session.clientId)}`;
      const tmpl = buildPortalReplyNotificationEmail({
        studioName: studio.name,
        clientProfileUrl,
      });
      const sendResult = await sendEmailSafely({
        to: recipient,
        subject: tmpl.subject,
        html: tmpl.html,
        text: tmpl.text,
      });
      if (sendResult.ok) {
        emailSent = true;
      } else {
        emailErrorString = shortReplyError(sendResult.error);
        console.error(
          JSON.stringify({
            event: "portal_reply_email_send_failed",
            replyId: created.id,
            retryable: sendResult.retryable,
            error: sendResult.error,
            timestamp: new Date().toISOString(),
          }),
        );
      }
    }
  }

  const stampPayload = emailSent
    ? {
        notification_email_sent_at: new Date().toISOString(),
        notification_email_error: null,
      }
    : {
        notification_email_sent_at: null,
        notification_email_error: emailErrorString,
      };
  const { error: stampErr } = await admin
    .from("client_portal_message_replies")
    .update(stampPayload)
    .eq("id", created.id)
    .eq("studio_id", session.studioId);
  if (stampErr) {
    console.error(
      JSON.stringify({
        event: "portal_reply_notification_stamp_failed",
        replyId: created.id,
        code: dbErrorCode(stampErr),
        timestamp: new Date().toISOString(),
      }),
    );
  }

  after(() => revalidatePath("/portal"));
  return { ok: true, replyId: created.id, emailSent };
}
