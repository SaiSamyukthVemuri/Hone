"use server";

import { revalidatePath } from "next/cache";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { commercialOperator, runCommand } from "@/lib/commercial/server";
import { currentWrongPlace, sendQueuedNotices, type DeliveryTally, type SendTally } from "@/lib/email/studio-notices";
import { isAgain, stillToSend, toDecide, type TermsNoticeStop } from "@/lib/legal/terms-notice";
import { termsNoticePhrase } from "@/lib/legal/terms-notice-phrase";
import { currentTermsNoticeStop, loadTermsNotice, readTermsNoticeDelivery, termsNoticeMessage } from "@/lib/legal/terms-notice-server";
import { recordOpsAlert } from "@/lib/ops/alerts";

const PAGE = "/admin/terms-notice";
const SENT = "terms_notice_sent";
const CHOSEN = "terms_notice_choice";

export type TermsNoticeResult =
  | { status: "dry_run"; would: string[]; stop: TermsNoticeStop | null }
  | { status: "done"; tally: SendTally; otherText: number }
  | { status: "stopped"; stop: TermsNoticeStop }
  | { status: "phrase" | "undecided" | "nobody" | "changed" | "unread" | "failed" };

// Constraint: anything but the word "send" is a dry run, which writes nothing and sends nothing.
export async function termsNoticeAction(input: { mode?: string; shown: string; again?: boolean; phrase?: string }): Promise<TermsNoticeResult> {
  const operator = await commercialOperator(SENT, null);
  const plan = await loadTermsNotice(operator.admin);
  if (!plan) return { status: "unread" };
  const chosen = stillToSend(plan, input.again === true);
  const stop = currentTermsNoticeStop();
  if (input.mode !== "send") return { status: "dry_run", would: chosen.map((r) => r.email), stop };
  if (stop) return { status: "stopped", stop };
  if (input.shown !== plan.fingerprint) return { status: "changed" };
  if (toDecide(plan).length > 0) return { status: "undecided" };
  if (chosen.length === 0) return { status: "nobody" };
  if (String(input.phrase ?? "").trim() !== termsNoticePhrase(chosen.length, plan.version, chosen.filter(isAgain).length)) return { status: "phrase" };

  const answer = await runCommand(operator, "queue_terms_notices", {
    p_version: plan.version, p_messages: chosen.map((r) => termsNoticeMessage(r, plan.appliesFrom)),
  }, { action: SENT, id: plan.version });
  if (answer.status === "changed") return { status: "changed" };
  if (answer.status !== "queued" || !Array.isArray(answer.messages)) return { status: "failed" };
  const queued = answer.messages as { id: string; state: string; same: boolean }[];
  const open = queued.filter((m) => m.state === "pending");
  const same = open.filter((m) => m.same);
  const otherText = open.length - same.length;
  const tally = await sendQueuedNotices(operator.admin, same.map((m) => m.id));
  const notSent = tally.failed + tally.uncertain + tally.pending + tally.untouched + otherText;
  const metadata = { version: plan.version, chosen: chosen.length, left_out: plan.recipients.filter((r) => r.leftOut).length, again: chosen.filter(isAgain).length, accepted_late: chosen.filter((r) => r.acceptedLate).length, ...tally, other_text: otherText };
  await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action: SENT, targetType: "terms_notice", targetId: plan.version, outcome: notSent === 0 ? "succeeded" : "failed", metadata });
  if (notSent > 0) {
    await recordOpsAlert({ severity: "warning", event: "terms_notice_not_sent", message: "Some people did not get the email about the new Terms, or it is unknown. See Admin, Terms notice.", route: PAGE, safeDetails: metadata });
  }
  revalidatePath(PAGE);
  return { status: "done", tally, otherText };
}

export async function termsNoticeChoiceAction(input: { userId: string; leaveOut: boolean }): Promise<"saved" | "changed" | "failed" | "wrong_place"> {
  const operator = await commercialOperator(CHOSEN, null);
  if (currentWrongPlace()) return "wrong_place";
  const person = (await loadTermsNotice(operator.admin))?.recipients.find((r) => r.userId === String(input.userId));
  if (!person) return "changed";
  const answer = await runCommand(operator, "choose_terms_notice", { p_users: person.userIds, p_left_out: input.leaveOut === true }, { action: CHOSEN, id: person.userId });
  revalidatePath(PAGE);
  return answer.status === "saved" || answer.status === "changed" ? answer.status : "failed";
}

export async function termsNoticeDeliveryAction(): Promise<{ status: "read"; tally: DeliveryTally } | { status: "unread" | "wrong_place" }> {
  const operator = await commercialOperator("terms_notice_delivery_read", null);
  if (currentWrongPlace()) return { status: "wrong_place" };
  const plan = await loadTermsNotice(operator.admin);
  if (!plan) return { status: "unread" };
  try {
    const tally = await readTermsNoticeDelivery(operator.admin, plan);
    if (tally.bounced > 0) {
      await recordOpsAlert({ severity: "warning", event: "terms_notice_bounced", message: "An email about the new Terms bounced. See Admin, Terms notice.", route: PAGE, safeDetails: { version: plan.version, bounced: tally.bounced } });
    }
    revalidatePath(PAGE);
    return { status: "read", tally };
  } catch {
    return { status: "unread" };
  }
}
