import { describe, expect, it } from "vitest";
import type { Attention } from "@/lib/admin/attention";
import { buildSample, sampleFromRows, sampleRows, type SampleIssueState } from "@/lib/admin/business/sample";
import { agoText, alertIssues, attentionRows, barsOf, causeOf, factIssues, sampleIssues, type AlertRow } from "@/lib/admin/issues";

const NOW = "2026-12-24T21:00:00.000Z";
const names = new Map([["a", "Alder"], ["b", "Birch"]]);
let n = 0;
const alert = (over: Partial<AlertRow> = {}): AlertRow => ({ id: "x" + ++n, at: "2026-12-24T20:00:00.000Z", event: "payment_receipt_send_failed_terminal", severity: "critical", studioId: "a", record: "r" + n, attempt: null, ...over });
const sample = buildSample();
const withIssues = (issues: Record<string, SampleIssueState>) => sampleFromRows([...sampleRows(sample).filter((r) => r.kind !== "issue_state"), ...Object.entries(issues).map(([id, body]) => ({ kind: "issue_state" as const, id, body }))])!;

describe("causeOf", () => {
  it.each([
    ["payment_receipt_send_failed_terminal", "receipts"], ["recorded_receipt_send_ambiguous_claim_held", "receipts"], ["auto_payment_receipt_threw", "receipts"],
    ["charge_refunded_no_match", "refunds"], ["payment_refund_failed", "refunds"], ["session_payment_needs_manual_review", "payments"], ["payment_intent_succeeded_no_match", "payments"],
    ["platform_fee_missing_at_stripe", "platform-fee"], ["books_stripe_fees_read_failed", "platform-fee"], ["card_on_file_setup_rejected", "cards"], ["card_change_notice_skipped_no_active_owner", "emails"],
    ["sms_delivery_failed", "texts"], ["waitlist_invitation_sms_failed", "texts"], ["reminder_send_exhausted", "reminders"], ["cancellation_email_unconfirmed", "emails"], ["cron_route_failed", "jobs"],
    ["calendar_reconcile_stale", "calendar"], ["treatment_image_sign_failed", "photos"], ["smoke_test_critical_alert_app_path", "tests"], ["mark_complete_rpc_error", "other:mark_complete_rpc_error"],
  ])("%s belongs to %s", (event, key) => expect(causeOf({ event, severity: "critical" })).toBe(key));
  it("a note without a problem never becomes a problem", () => expect(causeOf({ event: "charge_refunded_out_of_band_reconciled", severity: "info" })).toBe("notes"));
});

describe("alertIssues", () => {
  it("tells repeated attempts from the records they are about", () => {
    const [issue] = alertIssues([alert({ record: "one" }), alert({ record: "one" }), alert({ record: "one", studioId: "b" }), alert({ record: "two", studioId: "b" })], names);
    expect(issue).toMatchObject({ key: "receipts", tone: "danger", facts: ["2 receipts", "4 failed attempts", "2 studios"], summary: "4 failed attempts across 2 studios" });
  });
  it("keeps what belongs to no studio visible", () => {
    const [issue] = alertIssues([alert({ studioId: null, event: "cron_route_failed", severity: "warning" })], names);
    expect(issue).toMatchObject({ tone: "warning", rows: [{ name: "Not tied to one studio", cell: "1" }] });
  });
  it("tests and notes are listed but are never rows of the Overview", () => {
    const issues = alertIssues([alert({ event: "smoke_test_critical_alert_app_path" }), alert({ severity: "info" }), alert()], names);
    expect(issues.map((i) => [i.key, i.tone]).sort()).toEqual([["notes", "info"], ["receipts", "danger"], ["tests", "info"]]);
    expect(attentionRows(issues).map((r) => r.key)).toEqual(["receipts"]);
  });
});

describe("barsOf", () => {
  it("counts by hour within half a day and by day beyond, and never invents one from a single alert", () => {
    expect(barsOf(["2026-12-24T18:10:00Z", "2026-12-24T20:05:00Z", "2026-12-24T20:55:00Z"])).toEqual({ unit: "hour", values: [{ label: "1 PM", value: 1 }, { label: "2 PM", value: 0 }, { label: "3 PM", value: 2 }] });
    expect(barsOf(["2026-12-22T02:00:00Z", "2026-12-23T15:00:00Z"])).toEqual({ unit: "day", values: [{ label: "Dec 21", value: 1 }, { label: "Dec 22", value: 0 }, { label: "Dec 23", value: 1 }] });
    expect(barsOf(["2026-12-24T18:10:00Z"])).toBeNull();
  });
});

describe("factIssues", () => {
  const item = (kind: string, id: string, tone: Attention["tone"] = "warning", at?: string): Attention => ({ key: kind + id, kind, tone, title: "Studio " + id, studioId: id, facts: [{ text: "Said", at }], href: "/admin/studios/" + id });
  it("one kind of problem is one group with its worst urgency and its sum", () => {
    const owed = new Map([["a", { cents: 4900, currency: "usd" }], ["b", { cents: 9900, currency: "usd" }]]);
    const [issue] = factIssues([item("unpaid", "a"), item("unpaid", "b", "danger")], owed, Date.parse(NOW));
    expect(issue).toMatchObject({ key: "unpaid", tone: "danger", summary: "2 studios · $148 outstanding", figure: { value: "$148", note: "2 studios" }, rows: [{ cell: "$49" }, { cell: "$99" }] });
  });
  it("a sum that is not known in full is unknown, and two currencies are never added", () => {
    for (const b of [{ cents: null, currency: "usd" }, { cents: 9900, currency: "cad" }]) {
      const [issue] = factIssues([item("unpaid", "a"), item("unpaid", "b")], new Map([["a", { cents: 4900, currency: "usd" }], ["b", b]]), Date.parse(NOW));
      expect(issue!.figure!.value).toBe("Unknown");
    }
  });
  it("invitations say how long the owners still have", () => {
    const [issue] = factIssues([item("lapses", "a", "warning", "2026-12-26T20:00:00.000Z"), item("lapses", "b", "warning", "2026-12-26T21:00:00.000Z")], new Map(), Date.parse(NOW));
    expect(issue).toMatchObject({ summary: "2 studio owners have 2 days left", figure: { value: "2", note: "Within 48 hours" } });
  });
});

describe("the sample", () => {
  it("has the three groups of the approved design", () => {
    const issues = sampleIssues(sample);
    expect(issues.map((i) => [i.title, i.tone, i.summary])).toEqual([
      ["Receipt emails failed", "danger", "12 failed attempts across 3 studios"], ["Subscriptions past due", "warning", "2 studios · $148 outstanding"], ["Invitations expiring", "warning", "5 studio owners have 2 days left"],
    ]);
    expect(issues[0]).toMatchObject({ facts: ["9 receipts", "12 failed attempts", "3 studios"], bars: { unit: "hour" } });
    expect(issues[0]!.bars!.values.map((v) => v.value)).toEqual([1, 0, 3, 2, 2, 4]);
    expect(issues[0]!.rows.map((r) => [r.name, r.cell])).toEqual([["Linden Studio", "4"], ["Cedar Room", "3"], ["Juniper Studio", "2"]]);
    expect(agoText(issues[0]!.latest!, sample.book.now)).toBe("8 min ago");
    expect(attentionRows(issues).map((r) => [r.title, r.detail])).toEqual([["Receipt emails failed", "9 receipts across 3 studios"], ["Payments past due", "2 studios owe $148"], ["Invitations expiring", "5 owners have 2 days left"]]);
  });
  it("a closed group leaves the list, and one that was opened again returns", () => {
    const closed = { note: "Done", at: sample.book.now, by: "op@example.test" };
    expect(sampleIssues(withIssues({ receipts: { closed } })).map((i) => i.key)).toContain("calendar");
    expect(sampleIssues(withIssues({ receipts: { closed } })).map((i) => i.key)).not.toContain("receipts");
    const one = sample.receipts[0]!;
    expect(sampleIssues(withIssues({ receipts: { sent: [one.id] } })).find((i) => i.key === "receipts")!.facts[0]).toBe("8 receipts");
  });
});
