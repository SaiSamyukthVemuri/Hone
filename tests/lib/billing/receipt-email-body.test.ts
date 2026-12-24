import { describe, expect, it } from "vitest";
import { buildReceiptDocument, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { buildIssuedRecordedReceipt, parseReceiptSnapshot, type IssuedReceipt } from "@/lib/billing/receipt-snapshot";
import { renderProtectedReceiptBody } from "@/lib/billing/receipt-email-body";
import { renderReceiptEmail, toReceiptFacts } from "@/lib/email/templates/payment-receipt";

const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const raw = (over: Record<string, unknown> = {}) => ({
  v: "1", source: "settlement", method: "paid_cash", currency: "cad", amount_paid_cents: 9040, waived_cents: null,
  paid_at: "2027-01-15T19:00:00Z", tax_scope: "payment", bill: null, subtotal_cents: 8000, tax_cents: 1040, tax_date: "2027-01-15",
  tax_registration: "123456789RT0001", tax_lines: [{ label: "hst", rate_milli_pct: 13000, tax_cents: 1040 }],
  appointment_id: id(1), appointment_starts_at: "2027-01-15T17:00:00Z", service_name: "Laser, full legs",
  client_id: id(2), client_name: "Dana Client", client_preferred_name: null,
  studio: { name: "Willow Studio", legal_entity_name: "Willow Studio Inc.", address: "1 Main St, Toronto", postcare_contact_email: "desk@willow.example",
    owner_email: null, timezone: "America/Toronto" },
  ...over,
});
const issued = (over: Record<string, unknown> = {}): IssuedReceipt => {
  const snapshot = parseReceiptSnapshot(raw(over));
  if (!snapshot) throw new Error("fixture snapshot did not parse");
  return { number: "000042", snapshot, state: "current" };
};
const recorded = (source: "settlement" | "visit_external_payment", over: Record<string, unknown> = {}, live: unknown = null) =>
  buildIssuedRecordedReceipt({ source, id: id(3) }, issued({ source, ...over }), live as never, null)!;
const card = (reason: string) =>
  buildReceiptDocument(toReceiptFacts({
    studioName: "Willow Studio", studioContactEmail: "desk@willow.example", clientName: "Dana Client", chargeReasonLabel: reason,
    amountCents: 5000, currencyCode: "cad", chargedAt: new Date("2027-01-15T19:00:00Z"), stripePaymentIntentId: "pi_test_1",
    stripeChargeId: "ch_test_1", last4: "4242", livemode: false,
  }));
const refund = (amountCents: number) => ({
  refunds: [{ id: id(9), amountCents, reversedTaxCents: null, confirmedAt: "2027-01-20T15:00:00Z" }], refundedCents: amountCents,
});

const cases: Array<[string, ReceiptDocument, string[]]> = [
  ["card session payment", card("Session payment"), ["Session payment", "$50.00 CAD"]],
  ["card no-show fee", card("No-show fee"), ["No-show fee", "$50.00 CAD"]],
  ["cash", recorded("settlement"), ["000042", "Cash", "HST (13%): $10.40 CAD", "$90.40 CAD", "123456789RT0001"]],
  ["e-transfer", recorded("settlement", { method: "paid_e_transfer" }), ["000042", "E-transfer", "$90.40 CAD"]],
  ["other external", recorded("visit_external_payment", { method: "paid_other_external" }), ["000042", "Other"]],
  ["$0 waiver", recorded("settlement", { method: "waived", amount_paid_cents: 0, waived_cents: 8000, fee_cents: 8000, subtotal_cents: null, tax_cents: null,
    tax_lines: [], tax_registration: null }), ["Amount waived: $80.00 CAD", "Remaining balance: $0.00 CAD"]],
  ["partial refund", recorded("visit_external_payment", {}, refund(2000)), ["$90.40 CAD", "$20.00 CAD"]],
  ["full refund", recorded("visit_external_payment", {}, refund(9040)), ["$90.40 CAD", "$0.00 CAD"]],
];

describe("the protected receipt body carries every fact and none of the owner-customizable frame", () => {
  it.each(cases)("%s", (_name, doc, facts) => {
    const body = renderProtectedReceiptBody(doc);
    for (const fact of facts) expect(body.text).toContain(fact);
    for (const row of doc.detailRows) expect(body.text).toContain(`${row.label}: ${row.value}`);
    expect(body.text).toContain(doc.taxDisclaimer);
    for (const frame of [doc.greeting, doc.lead, doc.footer, doc.supportLine].filter((line) => line && line !== doc.studioDisplayName)) expect(body.text).not.toContain(frame);
    expect(body.html).toContain('data-hone-receipt-body="protected"');
    expect(body.html).not.toMatch(/<html|<body|Hone<\/td>/);
  });

  it("escapes every value it renders", () => {
    const doc = { ...card("Session payment"), detailRows: [{ label: "Service", value: "<script>x</script>", monospace: false }] };
    expect(renderProtectedReceiptBody(doc).html).toContain("&lt;script&gt;x&lt;/script&gt;");
  });

  it("the full receipt email still renders the same detail rows as the protected body", () => {
    const doc = recorded("settlement");
    const detail = renderProtectedReceiptBody(doc).html.split("\n").slice(2, 3).join("");
    expect(renderReceiptEmail(doc).html).toContain(detail.trim());
  });
});
