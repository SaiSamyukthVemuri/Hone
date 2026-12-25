"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loadSample } from "@/lib/admin/business/book-reads";
import { readOpenAlerts, readReceiptStates } from "@/lib/admin/issue-reads";
import { causeOf, issueHref, OPERATIONS } from "@/lib/admin/issues";
import { keepSampleIssue } from "@/lib/admin/sample-state";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { sendPaymentChargeReceipt } from "@/lib/billing/payment-receipt";
import { commercialOperator, runCommand } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE as UUID } from "@/lib/studio/owned-studio";

export type IssueState = { message: string } | null;
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const FAILED = "This did not work and nothing changed. Try again.";
const CHANGED = "This group changed since you opened the page. Load it again and look once more.";
const UNREAD = "The open alerts could not be read, so nothing changed. Try again.";
const noteWrong = (note: string) => note.length < 1 || note.length > 500;
const NOTE = "Write down what you did, in 500 characters at most.";

function leave(href: string): never {
  revalidatePath("/admin", "layout");
  redirect(href);
}

export async function resolveIssueAction(_: IssueState, form: FormData): Promise<IssueState> {
  const cause = text(form, "cause"), seen = text(form, "seen"), note = text(form, "note");
  const operator = await commercialOperator("issue_resolved", cause || null, "issue");
  if (noteWrong(note)) return { message: NOTE };
  if (form.get("checked") !== "yes") return { message: "Confirm that you checked it." };
  if (Number.isNaN(Date.parse(seen))) return { message: CHANGED };
  const sample = await loadSample();
  if (sample) {
    const now = sample.book.now, entry = { note, at: now, by: operator.email };
    const history = [...(sample.issues[cause]?.history ?? []), { action: "resolved" as const, ...entry }];
    if (!(await keepSampleIssue(operator, sample, cause, "issue_resolved", { closed: entry, history }))) return { message: FAILED };
  } else {
    const open = await readOpenAlerts();
    if (!open) return { message: UNREAD };
    // Constraint: only alerts that were on the screen are closed, so a newer one stays open.
    const ids = open.alerts.filter((alert) => causeOf(alert) === cause && alert.at <= seen).map((alert) => alert.id);
    if (ids.length === 0) return { message: CHANGED };
    const { status } = await runCommand(operator, "resolve_hone_issue", { p_cause: cause, p_alerts: ids, p_note: note }, { action: "issue_resolved", id: cause, type: "issue" });
    if (status !== "resolved") return { message: status === "changed" ? CHANGED : FAILED };
  }
  leave(OPERATIONS + "?show=resolved&done=resolved");
}

export async function reopenIssueAction(_: IssueState, form: FormData): Promise<IssueState> {
  const id = text(form, "action"), note = text(form, "note");
  const operator = await commercialOperator("issue_reopened", id || null, "issue");
  if (noteWrong(note)) return { message: "Write down why, in 500 characters at most." };
  const sample = await loadSample();
  let cause = id;
  if (sample) {
    const state = sample.issues[id];
    if (!state?.closed) return { message: CHANGED };
    const history = [...(state.history ?? []), { action: "reopened" as const, note, at: sample.book.now, by: operator.email }];
    if (!(await keepSampleIssue(operator, sample, id, "issue_reopened", { closed: null, history }))) return { message: FAILED };
  } else {
    if (!UUID.test(id)) return { message: CHANGED };
    const { data, error } = await operator.admin.from("hone_issue_actions").select("cause").eq("id", id).maybeSingle();
    if (error) return { message: FAILED };
    if (!data) return { message: CHANGED };
    cause = data.cause;
    const { status } = await runCommand(operator, "reopen_hone_issue", { p_action: id, p_note: note }, { action: "issue_reopened", id: cause, type: "issue" });
    if (status !== "reopened") return { message: status === "changed" ? "These alerts are open already, or were closed again since." : FAILED };
  }
  leave(issueHref(cause, { done: "reopened" }));
}

const SEND: Record<string, string> = {
  already_sent: "This receipt has arrived at the email service since. Load the page again.",
  in_flight: "Hone does not know whether this receipt arrived, so it will not send a second one.",
  client_email_missing: "This client has no email address. The studio has to add one first.",
};

// Security: this sends one receipt email for a payment that succeeded. It never creates or repeats a charge.
export async function sendReceiptAgainAction(_: IssueState, form: FormData): Promise<IssueState> {
  const record = text(form, "record");
  const operator = await commercialOperator("receipt_sent_again", record || null, "receipt");
  const sample = await loadSample();
  if (sample) {
    const receipt = sample.receipts.find((r) => r.id === record), sent = sample.issues.receipts?.sent ?? [];
    if (!receipt || sent.includes(record)) return { message: CHANGED };
    if (!(await keepSampleIssue(operator, sample, "receipts", "receipt_sent_again", { sent: [...sent, record] }))) return { message: FAILED };
    leave(issueHref("receipts", { records: "all", done: "sample" }));
  }
  if (!UUID.test(record)) return { message: CHANGED };
  const [open, states] = await Promise.all([readOpenAlerts(), readReceiptStates([record])]);
  if (!open || !states) return { message: UNREAD };
  const own = open.alerts.filter((alert) => alert.attempt === record && causeOf(alert) === "receipts");
  const studioId = own.find((alert) => alert.studioId)?.studioId;
  if (!studioId || states.get(record) !== "failed") return { message: CHANGED };
  const answer = await sendPaymentChargeReceipt({ attemptId: record, studioId, practitionerId: operator.id, legalNameReader: async () => null });
  await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action: "receipt_sent_again", targetType: "receipt", targetId: record, studioId, outcome: answer.ok ? "succeeded" : "failed", metadata: answer.ok ? {} : { reason: answer.reason } });
  if (!answer.ok) return { message: SEND[answer.reason] ?? "The email was not sent. The payment is not touched." };
  const { status } = await runCommand(operator, "resolve_hone_issue", { p_cause: "receipts", p_alerts: own.map((alert) => alert.id), p_note: "The receipt was sent again." }, { action: "issue_resolved", id: "receipts", type: "issue" });
  leave(issueHref("receipts", { records: "all", done: status === "resolved" ? "sent" : "sent-open" }));
}
