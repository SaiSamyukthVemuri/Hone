// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSample } from "@/lib/admin/business/sample";
import type { AlertRow } from "@/lib/admin/issues";

const ATTEMPT = "11111111-1111-4111-8111-111111111111", STUDIO = "22222222-2222-4222-8222-222222222222", PAST = "33333333-3333-4333-8333-333333333333";
const H = vi.hoisted(() => ({ refuse: false, sample: null as unknown, open: null as unknown, states: null as unknown, calls: [] as [string, Record<string, unknown>][], kept: [] as Record<string, unknown>[], audit: [] as Record<string, unknown>[], sent: [] as Record<string, unknown>[], answer: { status: "resolved" } as Record<string, unknown>, mail: { ok: true } as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("GO " + to); } }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (row: Record<string, unknown>) => { H.audit.push(row); } }));
vi.mock("@/lib/admin/business/book-reads", () => ({ loadSample: async () => H.sample }));
vi.mock("@/lib/admin/issue-reads", () => ({ readOpenAlerts: async () => H.open, readReceiptStates: async () => H.states }));
vi.mock("@/lib/billing/payment-receipt", () => ({ sendPaymentChargeReceipt: async (args: Record<string, unknown>) => { H.sent.push(args); return H.mail; } }));
vi.mock("@/lib/commercial/server", () => ({
  commercialOperator: async () => {
    if (H.refuse) throw new Error("Not authorized.");
    return { id: "op", email: "op@example.test", admin: {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { cause: "receipts" }, error: null }) }) }) }),
      rpc: async (_name: string, args: Record<string, unknown>) => { H.kept.push(args); return { data: true, error: null }; },
    } };
  },
  runCommand: async (_operator: unknown, name: string, args: Record<string, unknown>) => { H.calls.push([name, args]); return H.answer; },
}));

const actions = await import("@/app/admin/ops-alerts/issue-actions");
const { OperationsView } = await import("@/app/admin/ops-alerts/operations-view");
const { alertIssues, sampleIssues } = await import("@/lib/admin/issues");
type Props = Parameters<typeof OperationsView>[0];

const sample = buildSample();
const alert = (id: string, over: Partial<AlertRow> = {}): AlertRow => ({ id, at: "2026-12-24T20:00:00.000Z", event: "payment_receipt_send_failed_terminal", severity: "critical", studioId: STUDIO, record: ATTEMPT, attempt: ATTEMPT, ...over });
const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
const resolve = (over: Record<string, string> = {}) => actions.resolveIssueAction(null, form({ cause: "receipts", seen: "2026-12-24T20:00:00.000Z", note: "Called the studio", checked: "yes", ...over }));
beforeEach(() => { Object.assign(H, { refuse: false, sample: null, open: { alerts: [alert("a"), alert("b"), alert("later", { at: "2026-12-24T20:00:00.001Z" }), alert("other", { event: "sms_send_failed" })], total: 4 }, states: new Map([[ATTEMPT, "failed"]]), calls: [], kept: [], audit: [], sent: [], answer: { status: "resolved" }, mail: { ok: true } }); });

const query = { show: "open", issue: "", studio: "", records: false, page: 1, done: "" } as const;
const names = new Map(sample.book.studios.map((s) => [s.id, s.name]));
const show = (over: Partial<Props> = {}) => {
  const props: Props = { data: { issues: sampleIssues(sample), names, owed: new Map(), unread: [], now: sample.book.now, sample, alertTotal: 12 }, query, technical: [], receipts: new Map(), past: null, checks: null, readLimit: 1000, ...over };
  const doc = new DOMParser().parseFromString(renderToStaticMarkup(createElement(OperationsView, props) as ReactNode), "text/html");
  return { doc, text: doc.body.textContent! };
};

describe("Operations", () => {
  it("shows the approved page from the sample", () => {
    const { text } = show();
    for (const part of ["Open issues grouped by cause", "December 24, 2026", "Open groups3", "1 urgent", "Failed email attempts12", "9 receipts in 3 studios", "Past due$148", "2 studios", "Expiring invites5", "Within 48 hours", "8 min ago", "Failed attempts by hour",
      "9 receipts\xa0 · \xa012 failed attempts\xa0 · \xa03 studios", "The payments succeeded.", "Never charge again.", "Linden Studio4", "Technical details", "Review 9 receipts"]) expect(text, part).toContain(part);
  });
  it("one studio's review lists only its receipts, each with one way to send it again", () => {
    const linden = sample.book.studios.find((s) => s.name === "Linden Studio")!.id;
    const { doc, text } = show({ query: { ...query, issue: "receipts", studio: linden } });
    expect(doc.querySelectorAll('input[name="record"]')).toHaveLength(4);
    expect(text).toContain("This closes all 12 alerts of the group, not only one studio.");
  });
  it("a receipt that may have arrived is never offered again", () => {
    const issues = alertIssues([alert("a"), alert("b", { record: PAST, attempt: PAST })], new Map([[STUDIO, "Example"]]));
    const { doc, text } = show({ data: { issues, names: new Map([[STUDIO, "Example"]]), owed: new Map(), unread: [], now: sample.book.now, sample: null, alertTotal: 2 }, query: { ...query, issue: "receipts", records: true }, receipts: new Map([[ATTEMPT, "unknown"], [PAST, "failed"]]) });
    expect([...doc.querySelectorAll<HTMLInputElement>('input[name="record"]')].map((i) => i.value)).toEqual([PAST]);
    expect(text).toContain("It may have arrived. Ask the client first.");
  });
  it("says when it could not read, when it cut the list, and never calls that a quiet day", () => {
    const { text } = show({ data: { issues: [], names, owed: new Map(), unread: ["alerts"], now: sample.book.now, sample: null, alertTotal: null } });
    expect(text).toContain("Could not read: alerts");
    expect(text).toContain("Failed email attemptsUnknown");
    expect(text).not.toContain("Nothing is wrong right now.");
    expect(show({ data: { issues: [], names, owed: new Map(), unread: [], now: sample.book.now, sample: null, alertTotal: 1204 } }).text).toContain("Only the newest 1000 of 1204 open alerts are grouped here");
  });
  it("keeps the history apart, with one way to open a group again", () => {
    const row = { id: PAST, cause: "receipts", action: "resolved" as const, note: "Called them", count: 3, at: sample.book.now, by: "op@example.test", canReopen: true };
    const { doc, text } = show({ query: { ...query, show: "resolved" }, past: { rows: [row, { ...row, id: "x", canReopen: false }], total: 2, single: 0, pages: 1, closed: [] } });
    expect(text).toContain("Called them");
    expect(doc.querySelectorAll('input[name="action"]')).toHaveLength(1);
  });
});

describe("closing a group", () => {
  it("closes only what was on the screen", async () => {
    await expect(resolve()).rejects.toThrow("GO /admin/ops-alerts?show=resolved&done=resolved");
    expect(H.calls).toEqual([["resolve_hone_issue", { p_cause: "receipts", p_alerts: ["a", "b"], p_note: "Called the studio" }]]);
  });
  it("needs a note, a check and an open alert, and refuses anybody else", async () => {
    expect(await resolve({ note: " " })).toMatchObject({ message: expect.stringContaining("Write down") });
    expect(await resolve({ checked: "" })).toMatchObject({ message: expect.stringContaining("Confirm") });
    expect(await resolve({ cause: "photos" })).toMatchObject({ message: expect.stringContaining("changed") });
    H.open = null;
    expect(await resolve()).toMatchObject({ message: expect.stringContaining("could not be read") });
    H.refuse = true;
    await expect(resolve()).rejects.toThrow("Not authorized.");
    expect(H.calls).toEqual([]);
  });
  it("opens a closed group again through its own record", async () => {
    H.answer = { status: "reopened" };
    await expect(actions.reopenIssueAction(null, form({ action: PAST, note: "It came back" }))).rejects.toThrow("GO /admin/ops-alerts?issue=receipts&done=reopened");
    expect(H.calls).toEqual([["reopen_hone_issue", { p_action: PAST, p_note: "It came back" }]]);
  });
  it("in the sample only the sample changes", async () => {
    H.sample = sample;
    await expect(resolve()).rejects.toThrow("GO");
    expect(H.calls).toEqual([]);
    expect(H.kept).toMatchObject([{ p_kind: "issue_state", p_id: "receipts", p_body: { closed: { note: "Called the studio" } } }]);
  });
});

describe("sending a receipt again", () => {
  const send = (record = ATTEMPT) => actions.sendReceiptAgainAction(null, form({ record }));
  it("sends one email for the payment that succeeded, then closes its alerts", async () => {
    await expect(send()).rejects.toThrow("done=sent");
    expect(H.sent).toMatchObject([{ attemptId: ATTEMPT, studioId: STUDIO }]);
    expect(H.calls).toMatchObject([["resolve_hone_issue", { p_alerts: ["a", "b", "later"] }]]);
    expect(H.audit).toMatchObject([{ action: "receipt_sent_again", outcome: "succeeded", studioId: STUDIO }]);
  });
  it.each(["unknown", "sent", "none"])("sends nothing when the state is %s", async (state) => {
    H.states = new Map([[ATTEMPT, state]]);
    expect(await send()).toMatchObject({ message: expect.any(String) });
    expect(H.sent).toEqual([]);
  });
  it("sends nothing without an open alert for that receipt", async () => {
    expect(await send(PAST)).toMatchObject({ message: expect.any(String) });
    expect(H.sent).toEqual([]);
  });
  it("keeps the alert open when the email fails", async () => {
    H.mail = { ok: false, reason: "client_email_missing" };
    expect(await send()).toMatchObject({ message: expect.stringContaining("no email address") });
    expect(H.calls).toEqual([]);
  });
  it("sends no email from the sample", async () => {
    H.sample = sample;
    await expect(send(sample.receipts[0]!.id)).rejects.toThrow("done=sample");
    expect(H.sent).toEqual([]);
    expect(H.kept).toMatchObject([{ p_body: { sent: [sample.receipts[0]!.id] } }]);
  });
});
