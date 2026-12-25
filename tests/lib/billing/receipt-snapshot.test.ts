import { describe, expect, it } from "vitest";
import { withFrozenCardTax } from "@/lib/billing/card-receipt-tax";
import {
  buildIssuedRecordedReceipt,
  parseReceiptSnapshot,
  type IssuedReceipt,
} from "@/lib/billing/receipt-snapshot";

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
const issued = (over: Record<string, unknown> = {}, state: IssuedReceipt["state"] = "current"): IssuedReceipt => {
  const snapshot = parseReceiptSnapshot(raw(over));
  if (!snapshot) throw new Error("fixture snapshot did not parse");
  return { number: "000042", snapshot, state };
};
const rows = (doc: { detailRows: ReadonlyArray<{ label: string; value: string }> }) =>
  Object.fromEntries(doc.detailRows.map((row) => [row.label, row.value]));

describe("a receipt is drawn from its frozen snapshot, with every field Sam listed", () => {
  it.each([
    ["settlement", "paid_cash", "Cash"],
    ["settlement", "paid_e_transfer", "E-transfer"],
    ["visit_external_payment", "paid_other_external", "Other"],
  ] as const)("%s %s", (source, method, label) => {
    const doc = buildIssuedRecordedReceipt({ source, id: id(3) }, issued({ source, method }), null, null)!;
    const r = rows(doc);
    expect(r["Receipt number"]).toBe("000042");
    expect(r.Business).toBe("Willow Studio Inc., 1 Main St, Toronto");
    expect(r.Service).toBe("Laser, full legs");
    expect(r["Appointment date"]).toBe("January 15, 2027");
    expect(r["HST (13%)"]).toBe("$10.40 CAD");
    expect(Object.values(r)).toContain("$90.40 CAD");
    expect(Object.values(r).join(" ")).toContain("123456789RT0001");
    expect(Object.values(r)).toContain(label);
    expect(doc.studioDisplayName).toBe("Willow Studio");
    expect(JSON.stringify(doc)).toContain("Dana Client");
  });

  it("a waiver shows the amount waived and nothing collected, with no tax", () => {
    const doc = buildIssuedRecordedReceipt({ source: "settlement", id: id(3) },
      issued({ method: "waived", amount_paid_cents: 0, waived_cents: 8000, fee_cents: 8000, subtotal_cents: null, tax_cents: null, tax_lines: [], tax_registration: null }), null, null)!;
    const r = rows(doc);
    expect(r["Amount waived"]).toBe("$80.00 CAD");
    expect(r["Remaining balance"]).toBe("$0.00 CAD");
    expect(Object.keys(r).join(" ")).not.toMatch(/paid/i);
    expect(Object.keys(r).join(" ")).not.toMatch(/HST|GST|PST|registration/);
  });

  it("a refund is appended live while the sale stays as issued", () => {
    const doc = buildIssuedRecordedReceipt({ source: "visit_external_payment", id: id(3) }, issued({ source: "visit_external_payment" }), {
      refunds: [{ id: id(9), amountCents: 2000, reversedTaxCents: 230, confirmedAt: "2027-01-20T15:00:00Z" }], refundedCents: 2000,
    } as never, null)!;
    expect(doc.lead).toContain("refund");
    expect(Object.values(rows(doc))).toContain("$90.40 CAD");
  });

  it("an assessed zero tax keeps its subtotal and tax rows, as the live read does", () => {
    const doc = buildIssuedRecordedReceipt({ source: "settlement", id: id(3) },
      issued({ amount_paid_cents: 9040, subtotal_cents: 9040, tax_cents: 0, tax_lines: [] }), null, null)!;
    expect(doc.taxDisclaimer).not.toContain("unavailable");
    expect(Object.keys(rows(doc)).join(" ")).toMatch(/Subtotal/);
    expect(Object.values(rows(doc)).join(" ")).not.toContain("123456789RT0001");
  });

  it("a payment on a taxed visit bill that was later reduced keeps the revised bill's scalar tax, which has no itemized lines", () => {
    const revised = { source: "visit_external_payment", tax_scope: "visit_bill", bill: { id: id(5), total_cents: 6780 },
      amount_paid_cents: 6780, subtotal_cents: 6000, tax_cents: 780, tax_lines: [] };
    expect(parseReceiptSnapshot(raw(revised))).not.toBeNull();
    const r = rows(buildIssuedRecordedReceipt({ source: "visit_external_payment", id: id(3) }, issued(revised), null, null)!);
    expect(r.Total).toBe("$67.80 CAD");
    expect(r.Subtotal).toBe("$60.00 CAD");
    expect(r.Tax).toBe("$7.80 CAD");
    expect(r["Amount paid"]).toBe("$67.80 CAD");
    expect(Object.keys(r).join(" ")).not.toMatch(/HST \(/);
  });

  it("a later correction adds an adjustment row and changes nothing else", () => {
    const current = buildIssuedRecordedReceipt({ source: "settlement", id: id(3) }, issued(), null, null)!;
    const corrected = buildIssuedRecordedReceipt({ source: "settlement", id: id(3) }, issued({}, "superseded"), null, null)!;
    expect(corrected.detailRows.slice(0, -1)).toEqual(current.detailRows);
    expect(rows(corrected).Adjustment).toContain("later corrected");
  });

  it("the Client row is the legal name frozen at issue, whatever the client is called now", () => {
    const now = { studioName: "x", studioContactEmail: null, clientName: "x", documentClientName: "Edited Later", timezone: "UTC" };
    const client = (over: Record<string, unknown>) => rows(buildIssuedRecordedReceipt({ source: "settlement", id: id(3) }, issued(over), null, now)!).Client;
    expect(client({ client_legal_name: "Issued Legal Name" })).toBe("Issued Legal Name");
    expect(client({ client_legal_name: null })).toBeUndefined();
  });

  it("a balance on an insured visit keeps its figures and is never called a balance, because the insurer's part is in it", () => {
    const balance = { source: "visit_external_payment", tax_scope: "visit_bill", bill: { id: id(5), total_cents: 17000, earlier_paid_cents: 3000 }, amount_paid_cents: 2000, subtotal_cents: 15000, tax_cents: 2000, tax_lines: [] };
    const receipt = (insured?: true) => { const i = issued(balance); if (insured) i.snapshot!.insured = true; return buildIssuedRecordedReceipt({ source: "visit_external_payment", id: id(3) }, i, null, null)!; };
    expect(receipt().lead).toContain("toward a balance of $170.00");
    const text = JSON.stringify(receipt(true));
    expect(text).not.toMatch(/balance|\bowe|amount due/i);
    expect(rows(receipt(true))).toMatchObject({ "Amount paid": "$20.00 CAD", "Rest of visit, with insurer's part": "$170.00 CAD", "Rest of visit, subtotal": "$150.00 CAD" });
  });

  it("a card receipt for a balance on an insured visit says the same", () => {
    const i = issued({ source: "charge_attempt", method: "card", tax_scope: "visit_bill", bill: { id: id(5), total_cents: 17000, earlier_paid_cents: 3000 }, amount_paid_cents: 2000, subtotal_cents: 15000, tax_cents: 2000, tax_lines: [] });
    const doc = { detailRows: [] } as never;
    expect(JSON.stringify(withFrozenCardTax(doc, i.snapshot!))).toContain("Balance after earlier payment");
    expect(JSON.stringify(withFrozenCardTax(doc, { ...i.snapshot!, insured: true }))).not.toMatch(/balance/i);
  });

  it("a part waiver on an insured visit names no remaining balance", () => {
    const waiver = { method: "waived", amount_paid_cents: 0, waived_cents: 5000, fee_cents: 20000, subtotal_cents: null, tax_cents: null, tax_lines: [], tax_registration: null };
    const receipt = (insured?: true) => { const i = issued(waiver); if (insured) i.snapshot!.insured = true; return buildIssuedRecordedReceipt({ source: "settlement", id: id(3) }, i, null, null)!; };
    expect(receipt().lead).toContain("The remaining balance is $150.00");
    expect(JSON.stringify(receipt(true))).not.toMatch(/balance|150\.00/i);
    expect(rows(receipt(true))["Amount waived"]).toBe("$50.00 CAD");
  });

  it("refuses a snapshot whose tax lines do not add up, or that is missing a required fact", () => {
    expect(parseReceiptSnapshot(raw({ tax_lines: [{ label: "hst", rate_milli_pct: 13000, tax_cents: 1 }] }))).toBeNull();
    expect(parseReceiptSnapshot(raw({ v: "2" }))).toBeNull();
    expect(parseReceiptSnapshot(raw({ client_id: null }))).toBeNull();
    expect(parseReceiptSnapshot(raw({ studio: { name: "x" } }))).toBeNull();
  });
});
