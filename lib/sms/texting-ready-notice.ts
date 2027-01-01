import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordPractitionerNotificationAndWait } from "@/lib/notifications/practitioner-notifications";
import { correctByLabel, type Correction } from "./carrier-answer";
import { resolveStudioSmsSender } from "./studio-sender";
import { checkedClientSmsScope } from "./client-sms-scope";
import { parseTextChoice, sponsoredTextsNowOn, textsNowOn, type TextChoice } from "./text-kinds";
import { TEXTING_HREF } from "./texting-overview";

type TextingNotice = {
  studioId: string;
  eventType: "texting_ready" | "texting_needs_changes" | "texting_update";
  decisionId: string;
  title: string;
  body: string;
};

function tellOwner({ studioId, eventType, decisionId, title, body }: TextingNotice): Promise<void> {
  return recordPractitionerNotificationAndWait({
    studioId,
    practitionerId: null,
    eventType,
    title,
    body,
    appointmentId: null,
    clientId: null,
    href: TEXTING_HREF,
    dedupeKey: `${eventType}:${decisionId}`,
  });
}

async function tellReady(admin: SupabaseClient, studioId: string, approvalId: string): Promise<"told" | "checking" | "closed"> {
  // Constraint: the same body reaches the owner by email. Saved switches can exceed the studio's current agreement.
  const scope = await checkedClientSmsScope(admin, studioId);
  if (scope === null) return "checking";
  if (scope === "closed") return "closed";
  const body = scope === "ordinary" ? textsNowOn(await switchedOn(admin, studioId)) : sponsoredTextsNowOn(scope);
  if (!body) return "checking";
  await tellOwner({ studioId, eventType: "texting_ready", decisionId: approvalId, title: "Texting is ready", body });
  return "told";
}

async function switchedOn(admin: SupabaseClient, studioId: string): Promise<TextChoice | null> {
  try {
    const { data, error } = await admin.from("studios").select("send_confirmation_sms, send_24h_sms_reminders, send_2h_sms_reminders").eq("id", studioId).maybeSingle();
    return error ? null : parseTextChoice(data);
  } catch {
    return null;
  }
}

const NOT_SENDING_YET = /^texting_update:(.+):not_sending_yet$/;

export async function notifyTextingReady(input: { admin: SupabaseClient; studioId: string; approvalId: string }): Promise<"told" | "not_sending_yet" | "checking"> {
  const sender = await resolveStudioSmsSender(input.admin, input.studioId).catch(() => null);
  // Constraint: an approval the send path refuses, such as a paused studio, is never announced as ready.
  if (sender?.ok) {
    if (sender.source !== "studio") return "not_sending_yet";
    const result = await tellReady(input.admin, input.studioId, input.approvalId);
    if (result === "told") return result;
  } else if (sender?.reason === "no_active_sender") {
    return "not_sending_yet";
  }
  // Constraint: keep the approval and recovery key without claiming an unreadable or limited route is active.
  await notifyVerificationNews({
    admin: input.admin, studioId: input.studioId, decisionId: input.approvalId, news: { kind: "approved_checking" },
  });
  return "checking";
}

// Constraint: only when the owner's newest notice says "approved, not on yet", so a repeat tells nobody twice.
export async function notifySendingOpened(input: { admin: SupabaseClient; studioId: string; senderId: string }): Promise<{ readError: string | null }> {
  const { admin, studioId, senderId } = input;
  const { data, error } = await admin
    .from("practitioner_notifications")
    .select("dedupe_key")
    .eq("studio_id", studioId)
    .like("dedupe_key", `texting_%:${senderId}%`)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { readError: error.code ?? "unknown" };
  const [, approvalId] = NOT_SENDING_YET.exec((data as { dedupe_key: string } | null)?.dedupe_key ?? "") ?? [];
  if (!approvalId) return { readError: null };
  const sender = await resolveStudioSmsSender(admin, studioId).catch(() => null);
  if (!sender || (!sender.ok && sender.reason !== "no_active_sender")) return { readError: "sender_read_failed" };
  if (sender.ok && sender.source === "studio") {
    const result = await tellReady(admin, studioId, approvalId);
    if (result === "checking") return { readError: "scope_read_failed" };
  }
  return { readError: null };
}

export type VerificationNews =
  | { kind: "submitted" }
  | { kind: "sent_again" }
  | { kind: "approved_not_sending" }
  | { kind: "approved_checking" }
  | { kind: "send_again" }
  | { kind: "refused"; correction: Correction; stopped: boolean }
  | { kind: "stopped"; next: "under_review" | "send_again" }
  | { kind: "with_hone"; stopped: boolean };

const REVIEW_TIME = "Reviews typically take 3 to 5 business days.";
const HONE_LOOKS = "Hone has been told and is looking into it. You don't need to do anything.";
const STOPPED = "Texts from your number have stopped.";

function refusedBody(correction: Correction, timeZone: string | null): string {
  switch (correction.kind) {
    case "open":
      return correction.by
        ? `Twilio needs corrected details. Send them by ${correctByLabel(correction.by, timeZone)} to keep the faster review.`
        : "Twilio needs corrected details. See what to correct, then send your request again.";
    case "late":
      return "Twilio needs corrected details. You can still send them. The review follows the normal order.";
    case "with_hone":
      return `Twilio did not approve your number. ${HONE_LOOKS}`;
  }
}

export function verificationNotice(news: VerificationNews, timeZone: string | null): Pick<TextingNotice, "eventType" | "title" | "body"> {
  switch (news.kind) {
    case "submitted":
      return { eventType: "texting_update", title: "Texting request sent", body: `Twilio, our messaging provider, is reviewing it. ${REVIEW_TIME}` };
    case "sent_again":
      return { eventType: "texting_update", title: "Corrected request sent", body: `Twilio is reviewing your corrected details. ${REVIEW_TIME}` };
    case "approved_checking":
      return { eventType: "texting_update", title: "Your number is approved", body: "Hone could not confirm whether texts are on. Check Text messages in Settings." };
    case "approved_not_sending":
      return { eventType: "texting_update", title: "Your number is approved", body: "Texts from this number are not on yet. Your email settings stay the same." };
    case "send_again":
      return { eventType: "texting_needs_changes", title: "You can send your texting request again", body: "Open text messages to request approval for your number." };
    case "refused": {
      const body = refusedBody(news.correction, timeZone);
      if (news.stopped) return { eventType: "texting_needs_changes", title: "Your texting number needs attention", body: `${STOPPED} ${body}` };
      return { eventType: "texting_needs_changes", title: news.correction.kind === "with_hone" ? "Your number isn't approved yet" : "Texting needs changes", body };
    }
    case "stopped":
      return {
        eventType: "texting_needs_changes",
        title: "Your texting number needs attention",
        body: news.next === "under_review" ? `${STOPPED} Twilio is reviewing your number again.` : `${STOPPED} Open text messages to request approval again.`,
      };
    case "with_hone":
      return { eventType: "texting_needs_changes", title: "Your texting number needs attention", body: `${news.stopped ? `${STOPPED} ` : ""}${HONE_LOOKS}` };
  }
}

async function studioTimeZone(admin: SupabaseClient, studioId: string): Promise<string | null> {
  try {
    const { data, error } = await admin.from("studios").select("timezone").eq("id", studioId).maybeSingle();
    if (error) return null;
    const zone = (data as { timezone?: unknown } | null)?.timezone;
    return typeof zone === "string" && zone ? zone : null;
  } catch {
    return null;
  }
}

export async function notifyVerificationNews(input: { admin: SupabaseClient; studioId: string; decisionId: string; news: VerificationNews }): Promise<void> {
  const { admin, studioId, decisionId, news } = input;
  const dated = news.kind === "refused" && news.correction.kind === "open" && news.correction.by !== null;
  const noticeId = news.kind === "approved_not_sending" || news.kind === "approved_checking" ? `${decisionId}:not_sending_yet` : decisionId;
  await tellOwner({ studioId, decisionId: noticeId, ...verificationNotice(news, dated ? await studioTimeZone(admin, studioId) : null) });
}
