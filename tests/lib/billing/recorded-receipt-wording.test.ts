import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReceiptDocumentView } from "@/components/payment/receipt-document-view";
import type { ReceiptDocument } from "@/lib/billing/receipt-document";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { buildIssuedRecordedReceipt, parseReceiptSnapshot, type IssuedReceipt } from "@/lib/billing/receipt-snapshot";
import { renderProtectedReceiptBody } from "@/lib/billing/receipt-email-body";
import { renderReceiptEmail } from "@/lib/email/templates/payment-receipt";
import { extractPdfText } from "./helpers/pdf-text";

const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HST = { label: "hst", rate_milli_pct: 13000, tax_cents: 1300 };
const raw = (over: Record<string, unknown> = {}) => ({
  v: "1", source: "settlement", method: "paid_cash", currency: "cad", amount_paid_cents: 11300, waived_cents: null, fee_cents: null,
  paid_at: "2026-12-02T02:30:00Z", tax_scope: "payment", bill: null, subtotal_cents: 10000, tax_cents: 1300, tax_date: "2026-12-01",
  tax_registration: "123456789RT0001", tax_lines: [HST],
  appointment_id: id(1), appointment_starts_at: "2026-12-02T01:00:00Z", service_name: "Synthetic service",
  client_id: id(2), client_name: "Sample Client", client_preferred_name: null,
  studio: { name: "Example Studio", legal_entity_name: null, address: null, postcare_contact_email: "desk@example.test",
    owner_email: null, timezone: "America/Toronto" },
  ...over,
});
const UNTAXED = { subtotal_cents: null, tax_cents: null, tax_date: null, tax_lines: [], tax_registration: null };
const WAIVED = { method: "waived", amount_paid_cents: 0, waived_cents: 5000, fee_cents: 5000, ...UNTAXED };
const split = (paid: number) => ({ source: "visit_external_payment", tax_scope: "visit_bill", bill: { id: id(5), total_cents: 11300 }, amount_paid_cents: paid });

function receipt(over: Record<string, unknown> = {}, state: IssuedReceipt["state"] = "current", refunded: Array<[number, number | null]> = []): ReceiptDocument {
  const snapshot = parseReceiptSnapshot(raw(over));
  if (!snapshot) throw new Error("fixture snapshot did not parse");
  const live = {
    refunds: refunded.map(([amountCents, reversedTaxCents], index) => ({ id: id(90 + index), amountCents, reversedTaxCents, confirmedAt: "2026-12-05T15:00:00Z" })),
    refundedCents: refunded.reduce((sum, [cents]) => sum + cents, 0),
  };
  return buildIssuedRecordedReceipt({ source: snapshot.source as "settlement", id: id(3) }, { number: "000042", snapshot, state }, live as never, null)!;
}
const labels = (doc: ReceiptDocument) => doc.detailRows.map((row) => row.label);
const rows = (doc: ReceiptDocument) => Object.fromEntries(doc.detailRows.map((row) => [row.label, row.value]));
const squash = (text: string) => text.replace(/\s+/g, " ");

const view = (doc: ReceiptDocument, ownerNote?: string) =>
  renderToStaticMarkup(createElement(ReceiptDocumentView, { doc, ownerNote, backHref: "/back", backLabel: "Back", downloadHref: "/download" }));

const EVERY_KIND: Array<[string, ReceiptDocument]> = [
  ["cash", receipt()],
  ["e-transfer", receipt({ method: "paid_e_transfer" })],
  ["other", receipt({ method: "paid_other_external" })],
  ["no tax recorded", receipt(UNTAXED)],
  ["part of a visit", receipt(split(5000))],
  ["refunded", receipt(split(5000), "current", [[2000, 230]])],
  ["voided", receipt(split(5000), "voided")],
  ["superseded", receipt({}, "superseded")],
  ["waived", receipt(WAIVED)],
  ["partly waived", receipt({ ...WAIVED, fee_cents: 8000 })],
  ["superseded waiver", receipt(WAIVED, "superseded")],
];

describe("cash, e-transfer and other receipts use the approved wording", () => {
  it.each([["paid_cash", "Cash"], ["paid_e_transfer", "E-transfer"], ["paid_other_external", "Other"]])("%s", (method, label) => {
    const doc = receipt({ method });
    expect([doc.headline, doc.pdfHeading, doc.pdfTitle]).toEqual(["Payment receipt", "Payment receipt", "Payment receipt"]);
    expect(doc.subject).toBe("Payment receipt from Example Studio");
    expect(doc.lead).toBe("Thank you for your payment of $113.00 CAD to Example Studio.");
    expect(rows(doc)).toMatchObject({
      "Payment method": label, Subtotal: "$100.00 CAD", "HST (13%)": "$13.00 CAD", Total: "$113.00 CAD", "Amount paid": "$113.00 CAD",
      "Tax registration number": "123456789RT0001",
    });
  });

  it("dates the payment and the visit by the studio's calendar, with no time zone notation", () => {
    const doc = receipt();
    expect(rows(doc)).toMatchObject({ Date: "December 1, 2026", "Appointment date": "December 1, 2026" });
    expect(doc.pdfFileName).toBe("payment-receipt-2026-12-01.pdf");
    expect(rows(receipt({ studio: { ...raw().studio, timezone: "Asia/Tokyo" } })).Date).toBe("December 2, 2026");
  });

  it("shows a single tax once, by its own name", () => {
    const doc = receipt();
    expect(labels(doc).filter((label) => /tax|hst/i.test(label))).toEqual(["HST (13%)", "Tax registration number"]);
    expect(doc.detailRows.filter((row) => row.value === "$13.00 CAD")).toHaveLength(1);
    expect(doc.taxDisclaimer).toBe("");
  });

  it("shows every line when several taxes were recorded, and no combined line repeating them", () => {
    const doc = receipt({ tax_lines: [{ label: "gst", rate_milli_pct: 5000, tax_cents: 500 }, { label: "pst", rate_milli_pct: 8000, tax_cents: 800 }] });
    expect(rows(doc)).toMatchObject({ "GST (5%)": "$5.00 CAD", "PST (8%)": "$8.00 CAD" });
    expect(labels(doc)).not.toContain("Tax");
  });

  it("falls back to one Tax row when a recorded tax has no itemized line, and keeps an assessed zero", () => {
    expect(rows(receipt({ tax_lines: [] })).Tax).toBe("$13.00 CAD");
    expect(rows(receipt({ subtotal_cents: 11300, tax_cents: 0, tax_lines: [] }))).toMatchObject({ Subtotal: "$113.00 CAD", Tax: "$0.00 CAD" });
  });

  it("makes no tax claim when none was recorded", () => {
    const doc = receipt(UNTAXED);
    expect(rows(doc)["Amount paid"]).toBe("$113.00 CAD");
    expect(labels(doc).join(" ")).not.toMatch(/tax|subtotal|total/i);
    expect(renderReceiptEmail(doc).text).not.toMatch(/tax/i);
  });
});

describe("payments that are not the whole visit, or later changed, still read truthfully", () => {
  it("names the visit total for a part payment, and says the tax is the whole visit's", () => {
    const doc = receipt(split(5000));
    expect(doc.lead).toBe("Thank you for your payment of $50.00 CAD to Example Studio. This payment is toward a visit total of $113.00 CAD.");
    expect(rows(doc)).toMatchObject({ "Amount paid": "$50.00 CAD", "Visit subtotal": "$100.00 CAD", "HST (13%)": "$13.00 CAD", "Visit total": "$113.00 CAD" });
    expect(labels(doc)).not.toContain("Total");
    expect(labels(doc).join(" ")).not.toMatch(/balance|owing/i);
    expect(doc.taxDisclaimer).toBe("The tax shown is for the whole visit, not only this payment.");
  });

  it("calls a bill that follows an earlier payment the balance, never the visit total", () => {
    const part = split(5000);
    const doc = receipt({ ...part, bill: { ...part.bill, earlier_paid_cents: 5000 } });
    expect(doc.lead).toContain("This payment is toward a balance of $113.00 CAD.");
    expect(rows(doc)).toMatchObject({ "Amount paid": "$50.00 CAD", "Balance subtotal": "$100.00 CAD", "Balance after earlier payment": "$113.00 CAD" });
    expect(labels(doc)).not.toContain("Visit total");
    expect(doc.taxDisclaimer).toBe("The tax shown is for the whole balance, not only this payment.");
  });

  it("still calls it the balance when one payment covers all of it, and the visit total when nothing was paid earlier", () => {
    const whole = split(11300);
    const doc = receipt({ ...whole, bill: { ...whole.bill, earlier_paid_cents: 5000 } });
    expect(rows(doc)).toMatchObject({ "Amount paid": "$113.00 CAD", "Balance subtotal": "$100.00 CAD", "Balance after earlier payment": "$113.00 CAD" });
    expect(labels(doc)).not.toContain("Total");
    const none = split(5000);
    expect(labels(receipt({ ...none, bill: { ...none.bill, earlier_paid_cents: 0 } }))).toContain("Visit total");
  });

  it("reads as a whole payment when it covers the visit's full bill", () => {
    const doc = receipt(split(11300));
    expect(doc.lead).toBe("Thank you for your payment of $113.00 CAD to Example Studio.");
    expect(rows(doc)).toMatchObject({ Subtotal: "$100.00 CAD", Total: "$113.00 CAD" });
  });

  it("shows a part refund and a full refund without changing the original payment", () => {
    const part = receipt(split(5000), "current", [[2000, 230]]);
    expect(part.lead).toContain("$20.00 CAD of this payment was refunded.");
    expect(rows(part)).toMatchObject({ "Amount paid": "$50.00 CAD", Refunded: "$20.00 CAD", "Tax refunded": "$2.30 CAD", "Paid after refund": "$30.00 CAD" });
    const full = receipt(split(5000), "current", [[2000, 230], [3000, null]]);
    expect(full.lead).toContain("This payment was refunded in full.");
    expect(rows(full)).toMatchObject({ Refunded: "$50.00 CAD", "Paid after refund": "$0.00 CAD", "Tax refunded": "$2.30 CAD (where recorded)" });
  });

  it("never thanks the client for a payment the studio later voided or corrected", () => {
    expect(receipt(split(5000), "voided").lead).toBe("Example Studio later voided this payment. This receipt shows it as it was issued.");
    expect(receipt({}, "superseded").lead).toBe("Example Studio later corrected this payment. This receipt shows it as it was issued.");
    expect(receipt(WAIVED, "superseded").lead).toBe("Example Studio later corrected this fee waiver. This confirmation shows it as it was issued.");
  });
});

describe("a waived fee is a fee waiver confirmation, never a payment", () => {
  it("shows the original fee, the amount waived and the remaining balance, with no payment method or tax claim", () => {
    const doc = receipt(WAIVED);
    expect([doc.headline, doc.pdfHeading, doc.pdfTitle]).toEqual(Array(3).fill("Fee waiver confirmation"));
    expect(doc.subject).toBe("Fee waiver confirmation from Example Studio");
    expect(doc.lead).toBe("Example Studio has waived your $50.00 CAD fee. No payment is required.");
    expect(rows(doc)).toMatchObject({ "Original fee": "$50.00 CAD", "Amount waived": "$50.00 CAD", "Remaining balance": "$0.00 CAD", Date: "December 1, 2026" });
    expect(labels(doc).join(" ")).not.toMatch(/method|paid|tax|subtotal/i);
    expect(doc.taxDisclaimer).toBe("");
    expect(doc.pdfFileName).toBe("fee-waiver-confirmation-2026-12-01.pdf");
  });

  it("keeps the remaining balance of a part waiver and does not say that no payment is required", () => {
    const doc = receipt({ ...WAIVED, fee_cents: 8000 });
    expect(doc.lead).toBe("Example Studio has waived $50.00 CAD of your $80.00 CAD fee. The remaining balance is $30.00 CAD.");
    expect(rows(doc)).toMatchObject({ "Original fee": "$80.00 CAD", "Amount waived": "$50.00 CAD", "Remaining balance": "$30.00 CAD" });
  });

  it("invents no original fee or balance when the visit recorded no fee", () => {
    const doc = receipt({ ...WAIVED, fee_cents: null });
    expect(doc.lead).toBe("Example Studio has waived your $50.00 CAD fee.");
    expect(labels(doc)).toContain("Amount waived");
    expect(labels(doc)).not.toContain("Original fee");
    expect(labels(doc)).not.toContain("Remaining balance");
  });

  it("shows tax on a waiver only when the snapshot recorded it", () => {
    const doc = receipt({ ...WAIVED, subtotal_cents: 4425, tax_cents: 575, tax_date: "2026-12-01", tax_lines: [{ ...HST, tax_cents: 575 }] });
    expect(rows(doc)).toMatchObject({ Subtotal: "$44.25 CAD", "HST (13%)": "$5.75 CAD" });
    expect(labels(doc)).not.toContain("Amount paid");
  });
});

describe("no client-facing receipt mentions how Hone records or processes payments", () => {
  it.each(EVERY_KIND)("%s: portal, email and PDF", async (_name, doc) => {
    const email = renderReceiptEmail(doc);
    const pdf = squash(await extractPdfText(await renderReceiptPdf(doc)));
    for (const text of [JSON.stringify(doc), email.subject, email.text, email.html, renderProtectedReceiptBody(doc).html, view(doc), pdf]) {
      expect(text).not.toMatch(/outside Hone|via Hone|studio.recorded|recorded receiving|external|processor|Stripe|unavailable for this payment|\bUTC\b/i);
    }
    expect(pdf).toContain(doc.lead);
    expect(email.text).toContain(doc.lead);
    expect(email.text).not.toMatch(/\n{3,}/);
    expect(email.html).not.toMatch(/<td[^>]*>\s*<\/td>/);
    expect(renderProtectedReceiptBody(doc).html).not.toMatch(/<td[^>]*>\s*<\/td>/);
  });

  it("keeps the studio-recorded note off the receipt itself and out of print, for the owner's page only", () => {
    const markup = view(receipt(), "Recorded by your studio.");
    expect(markup).toMatch(/print:hidden">Recorded by your studio\.<\/p>/);
    expect(markup.slice(markup.indexOf("<article"))).not.toContain("Recorded by your studio");
    expect(view(receipt(WAIVED))).toContain('aria-label="Fee waiver confirmation"');
  });
});
