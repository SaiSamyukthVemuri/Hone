import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));

import { withRecordedCardTax } from "@/lib/billing/card-receipt-tax";
import { loadOwnerRecordedPaymentReceipt, loadOwnerRecordedPaymentReceipts } from "@/lib/billing/owner-recorded-payment-receipts";
import { buildReceiptDocument, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { interimReceiptNumber, withReceiptNumber } from "@/lib/billing/receipt-number";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { receiptTaxLabel } from "@/lib/billing/receipt-tax-rows";
import { buildRecordedPaymentReceiptDocument, type RecordedPaymentDetails } from "@/lib/billing/recorded-payment-receipt";
import { extractPdfText } from "./helpers/pdf-text";

const uid = (seed: number) => `20000000-0000-4000-8000-${String(seed).padStart(12, "0")}`;
const studioId = uid(1);
const clientId = uid(2);
const appointmentId = uid(3);
const paymentId = uid(4);
const owner = { viewer: { role: "owner" }, studioId, clientId };
const legacy = { ...owner, reference: { source: "settlement" as const, id: paymentId } };
const recordedAt = "2026-03-08T15:00:00.000Z";
const identity = { studioName: "Willow Studio", studioContactEmail: "payments@willow.example", clientName: "Dana", documentClientName: "Dana Reed" };
const settlement = {
  id: paymentId, studio_id: studioId, appointment_id: appointmentId,
  appointment: { id: appointmentId, studio_id: studioId, client_id: clientId, service: { name: "Laser, full legs" } },
  method: "paid_cash", amount_cents: 11300, currency: "cad", recorded_at: recordedAt, superseded_at: null,
  tax_settings_id: uid(6), tax_date: "2026-03-08", subtotal_cents: 10000, tax_cents: 1300,
};
const untaxed = { tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null };
const gstPst = [
  { id: uid(7), label: "gst", rate_milli_pct: 5000, tax_cents: 500 },
  { id: uid(8), label: "Provincial pst", rate_milli_pct: 8000, tax_cents: 800 },
];

function respond(tables: Record<string, unknown[]>) {
  mocks.fetch.mockImplementation(async (request: URL | RequestInfo) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const rows = tables[url.pathname.split("/").at(-1)!];
    if (!rows) throw new Error(`Unexpected query of ${url.pathname}`);
    return Response.json(rows, { headers: { "content-range": `0-${rows.length - 1}/${rows.length}` } });
  });
}

const rows = (document: ReceiptDocument) => Object.fromEntries(document.detailRows.map((row) => [row.label, row.value]));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createClient.mockResolvedValue(createClient("https://billing.test", "synthetic-key", {
    global: { fetch: mocks.fetch },
    auth: { autoRefreshToken: false, persistSession: false },
  }));
});

describe("one receipt per payment method", () => {
  it.each([
    ["paid_cash", "Cash"],
    ["paid_e_transfer", "E-transfer"],
    ["paid_other_external", "Other external"],
  ] as const)("%s: number, studio, service, subtotal, itemized tax and method", async (method, label) => {
    respond({ appointment_settlements: [{ ...settlement, method }], sale_tax_lines: gstPst });
    const result = await loadOwnerRecordedPaymentReceipt(legacy);
    if (!result.ok) throw new Error(result.reason);
    const document = buildRecordedPaymentReceiptDocument(result.payment, identity);
    expect(document.detailRows[0]).toEqual({ label: "Receipt number", value: `S-${paymentId.toUpperCase()}`, monospace: true });
    expect(rows(document)).toMatchObject({
      Studio: "Willow Studio", Client: "Dana Reed", Service: "Laser, full legs",
      "Amount recorded": "$113.00 CAD", "Payment method": label,
      Subtotal: "$100.00 CAD", Tax: "$13.00 CAD", "GST (5%)": "$5.00 CAD", "Provincial PST (8%)": "$8.00 CAD",
    });
    const text = (await extractPdfText(await renderReceiptPdf(document))).replace(/\s+/g, " ");
    for (const value of ["Receipt number", "GST (5%)", "Provincial PST (8%)", "$113.00 CAD", label]) expect(text).toContain(value);
  });

  it("card: itemized tax lines in capitals add up to the recorded tax", () => {
    const card = buildReceiptDocument({
      studioName: "Willow Studio", studioContactEmail: null, clientName: "Dana", reasonLabel: "Session payment",
      amountCents: 11300, currencyCode: "cad", paidAt: new Date(recordedAt), livemode: true,
      settlement: { kind: "card", last4: "4242", stripePaymentIntentId: "pi_synthetic", stripeChargeId: null },
    });
    const attempt = { amount_cents: 11300, currency: "cad", tax_settings_id: uid(6), tax_date: "2026-03-08", subtotal_cents: 10000, tax_cents: 1300 };
    const lines = [{ label: "hst", rateMilliPct: 13000, taxCents: 1300 }];
    const taxed = withRecordedCardTax(card, attempt, studioId, lines);
    if (!taxed) throw new Error("tax refused");
    const document = withReceiptNumber(taxed, interimReceiptNumber("charge_attempt", paymentId), "Laser, full legs");
    expect(rows(document)).toMatchObject({
      "Receipt number": `C-${paymentId.toUpperCase()}`, Service: "Laser, full legs",
      Subtotal: "$100.00 CAD", Tax: "$13.00 CAD", "HST (13%)": "$13.00 CAD", "Payment method": "Card ending in 4242",
    });
  });

  it("waiver: a $0.00 receipt naming the forgiven amount, with no tax rows", async () => {
    respond({ appointment_settlements: [{ ...settlement, method: "waived", amount_cents: 8000, ...untaxed }] });
    const result = await loadOwnerRecordedPaymentReceipt(legacy);
    if (!result.ok) throw new Error(result.reason);
    const document = buildRecordedPaymentReceiptDocument(result.payment, identity);
    expect(rows(document)).toMatchObject({ Fee: "$80.00 CAD", Waived: "$80.00 CAD", "Total paid": "$0.00 CAD" });
    expect(document.detailRows.some((row) => /tax|subtotal/i.test(row.label))).toBe(false);
    expect(document.taxDisclaimer).toBe("No tax applies to a waived fee.");
    expect(mocks.fetch.mock.calls.some(([url]) => String(url).includes("sale_tax_lines"))).toBe(false);
  });

  it("waiver of a $0 service is still a receipt", async () => {
    respond({ appointment_settlements: [{ ...settlement, method: "waived", amount_cents: 0, ...untaxed }] });
    const result = await loadOwnerRecordedPaymentReceipt(legacy);
    if (!result.ok) throw new Error(result.reason);
    expect(rows(buildRecordedPaymentReceiptDocument(result.payment, identity))["Total paid"]).toBe("$0.00 CAD");
  });

  it("refuses a waiver that carries tax: the record contradicts itself", async () => {
    respond({ appointment_settlements: [{ ...settlement, method: "waived", amount_cents: 11300 }], sale_tax_lines: gstPst });
    await expect(loadOwnerRecordedPaymentReceipt(legacy)).resolves.toEqual({ ok: false, reason: "not_viewable" });
  });
});

describe("tax itemization matches the recorded transaction", () => {
  it("refuses lines that do not add up to the recorded tax", async () => {
    respond({ appointment_settlements: [settlement], sale_tax_lines: [gstPst[0]] });
    await expect(loadOwnerRecordedPaymentReceipt(legacy)).resolves.toEqual({ ok: false, reason: "not_viewable" });
  });

  it.each([["hst", "HST"], ["Gst/Qst", "GST/QST"], ["  pst ", "PST"], ["Harmonized sales tax", "Harmonized sales tax"], ["Rst", "RST"]])(
    "draws %j as %j without editing the stored label", (stored, drawn) => {
      expect(receiptTaxLabel(stored)).toBe(drawn);
    },
  );
});

describe("receipt numbers are idempotent per payment", () => {
  it("is a pure function of the payment's source and immutable id", () => {
    expect(interimReceiptNumber("settlement", paymentId)).toBe(interimReceiptNumber("settlement", paymentId.toUpperCase()));
    const numbers = new Set((["charge_attempt", "visit_external_payment", "settlement"] as const).map((source) => interimReceiptNumber(source, paymentId)));
    expect(numbers.size).toBe(3);
  });

  it("gives the same number on every rebuild of the same payment", async () => {
    respond({ appointment_settlements: [settlement], sale_tax_lines: gstPst });
    const first = await loadOwnerRecordedPaymentReceipt(legacy);
    const second = await loadOwnerRecordedPaymentReceipt(legacy);
    if (!first.ok || !second.ok) throw new Error("read failed");
    const number = (payment: RecordedPaymentDetails) => buildRecordedPaymentReceiptDocument(payment, identity).detailRows[0];
    expect(number(first.payment)).toEqual(number(second.payment));
  });
});

describe("refunds and outstanding balances", () => {
  const base: RecordedPaymentDetails = {
    source: "visit_external_payment", id: paymentId, appointmentId, method: "paid_e_transfer", amountCents: 5000, currency: "cad",
    recordedAt, confirmedAt: recordedAt, tax: null, visitBill: null, refunds: [], refundedCents: 0, netCents: 5000,
  };
  const refund = { id: uid(9), amountCents: 1200, reversedTaxCents: null, confirmedAt: recordedAt };

  it.each([
    [1200, 3800, "partial refund", "$38.00 CAD"],
    [5000, 0, "full refund", "$0.00 CAD"],
  ])("a payment with %i cents returned shows the refund and what was kept", (refunded, net, wording, kept) => {
    const document = buildRecordedPaymentReceiptDocument(
      { ...base, refunds: [{ ...refund, amountCents: refunded }], refundedCents: refunded, netCents: net },
      identity,
    );
    expect(document.lead).toContain(wording);
    expect(rows(document)).toMatchObject({ "Amount recorded": "$50.00 CAD", "Amount retained": kept });
  });

  it("never lists an outstanding balance as a receipt", async () => {
    respond({ appointment_settlements: [{ ...settlement, method: "still_owes", ...untaxed }] });
    await expect(loadOwnerRecordedPaymentReceipt(legacy)).resolves.toEqual({ ok: false, reason: "not_viewable" });
    respond({ appointment_settlements: [], visit_external_payments: [] });
    await loadOwnerRecordedPaymentReceipts({ ...owner, studioTimezone: "UTC", period: { kind: "recent" } });
    const settlementQuery = mocks.fetch.mock.calls.map(([url]) => new URL(String(url)))
      .find((url) => url.pathname.endsWith("/appointment_settlements"))!.searchParams;
    expect(settlementQuery.get("method")).toBe("in.(paid_cash,paid_e_transfer,paid_other_external,waived)");
  });
});
