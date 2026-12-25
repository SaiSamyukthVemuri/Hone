import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));

import {
  loadOwnerRecordedPaymentReceipt,
  loadOwnerRecordedPaymentReceipts,
} from "@/lib/billing/owner-recorded-payment-receipts";
import { buildRecordedPaymentReceiptDocument } from "@/lib/billing/recorded-payment-receipt";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { extractPdfText, pdfPageCount } from "./helpers/pdf-text";

const uid = (seed: number) => `10000000-0000-4000-8000-${String(seed).padStart(12, "0")}`;
const studioId = uid(1);
const clientId = uid(2);
const appointmentId = uid(3);
const paymentId = uid(4);
const billId = uid(5);
const owner = { viewer: { role: "owner" }, studioId, clientId };
const external = { ...owner, reference: { source: "visit_external_payment" as const, id: paymentId } };
const legacy = { ...owner, reference: { source: "settlement" as const, id: paymentId } };
const recorded = "2026-03-08T02:20:00.000Z";
const confirmed = "2026-03-08T15:00:00.000Z";
const returned = "2026-03-10T18:13:00.000Z";
const identity = {
  studioName: "Willow Studio",
  studioContactEmail: "payments@willow.example",
  clientName: "Dana",
  documentClientName: "Dana Reed",
  timezone: "America/Toronto",
};
const payment = {
  id: paymentId, studio_id: studioId, appointment_id: appointmentId,
  appointment: { id: appointmentId, studio_id: studioId, client_id: clientId },
  method: "paid_e_transfer", amount_cents: 5000, currency: "cad", recorded_at: recorded,
};
const unknownTax = { tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null };
const settledPayment = { ...payment, ...unknownTax, superseded_at: null };
const taxSnapshot = { tax_settings_id: uid(6), tax_date: "2026-03-07", subtotal_cents: 10000, tax_cents: 1300 };
const saleTax = { id: uid(7), label: "HST", rate_milli_pct: 13000, tax_cents: 1300 };
const bill = { ...taxSnapshot, id: billId, total_cents: 11300, studio_id: studioId, appointment_id: appointmentId, currency: "cad" };
const splitPayment = { ...payment, state: "confirmed", confirmed_at: confirmed, voided_at: null, bill_id: billId, bill };
const refund = {
  id: uid(8), currency: "cad", status: "succeeded", amount_cents: 1200, reversed_tax_cents: 200, confirmed_at: returned,
};

function respond(tables: Record<string, unknown[] | Response>) {
  mocks.fetch.mockImplementation(async (request: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const table = url.pathname.split("/").at(-1)!;
    expect(init?.method).toBe("GET");
    const rows = tables[table];
    if (rows instanceof Response) return rows.clone();
    if (!rows) throw new Error(`Unexpected query of ${table}`);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const received = url.searchParams.get("received_at");
    const kept = received === null ? rows : rows.filter((row) => ((row as { received_at?: string | null }).received_at ?? null) === null === (received === "is.null"));
    const order = String(url.searchParams.get("order")).split(".")[0];
    if (received !== null) kept.sort((a, b) => String((b as Record<string, unknown>)[order]).localeCompare(String((a as Record<string, unknown>)[order])));
    const limit = Number(url.searchParams.get("limit") ?? rows.length);
    const data = kept.slice(offset, offset + limit);
    return Response.json(data, { headers: { "content-range": `${offset}-${offset + data.length - 1}/${rows.length}` } });
  });
}

function requests(table: string): URL[] {
  return mocks.fetch.mock.calls.map(([url]) => new URL(String(url)))
    .filter((url) => url.pathname.endsWith(`/${table}`));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createClient.mockResolvedValue(createClient("https://billing.test", "synthetic-key", {
    global: { fetch: mocks.fetch },
    auth: { autoRefreshToken: false, persistSession: false },
  }));
});

describe("owner-only recorded payment receipt source", () => {
  it("refuses other roles and malformed IDs before any read", async () => {
    const viewer = { role: "practitioner" };
    await expect(loadOwnerRecordedPaymentReceipt({ ...external, viewer })).resolves.toEqual({ ok: false, reason: "not_authorized" });
    await expect(loadOwnerRecordedPaymentReceipt({ ...legacy, reference: { ...legacy.reference, id: "invalid" } }))
      .resolves.toEqual({ ok: false, reason: "not_found" });
    await expect(loadOwnerRecordedPaymentReceipts({ ...owner, viewer, studioTimezone: "UTC", period: { kind: "recent" } }))
      .resolves.toEqual({ ok: false, reason: "not_authorized" });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it.each([
    ["paid_cash", "Cash", "usd", "$50.00 USD"],
    ["paid_e_transfer", "E-transfer", "cad", "$50.00 CAD"],
    ["paid_other_external", "Other", "usd", "$50.00 USD"],
  ] as const)("preserves the historical method and currency for %s", async (method, label, currency, amount) => {
    respond({ appointment_settlements: [{ ...settledPayment, method, currency }] });
    const result = await loadOwnerRecordedPaymentReceipt(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.payment).toMatchObject({ method, currency, confirmedAt: null, netCents: 5000, tax: null });
    const pdf = await renderReceiptPdf(buildRecordedPaymentReceiptDocument(result.payment, identity, "000042"));
    const preview = await extractPdfText(pdf);
    expect(preview).toContain("Payment receipt");
    expect(preview).toContain(`Thank you for your payment of ${amount}`);
    expect(preview).toContain("Dana Reed");
    expect(preview).toContain(label);
    expect(preview).toContain(amount);
    expect(preview).not.toMatch(/outside Hone|studio-recorded|external|UTC/i);
    expect(preview).not.toContain("Charged");
    expect(preview).not.toContain("Confirmed:");
  });

  it("renders a supplied number on a recorded split payment PDF from the original settings", async () => {
    const receipt_settings = { studio_id: studioId, id: taxSnapshot.tax_settings_id, registration_number: "TX-871" };
    respond({ visit_external_payments: [{ ...splitPayment, bill: { ...bill, receipt_settings } }], sale_tax_lines: [saleTax], payment_refunds: [refund] });
    const result = await loadOwnerRecordedPaymentReceipt(external);
    if (!result.ok) throw new Error(result.reason);
    const pdf = await renderReceiptPdf(buildRecordedPaymentReceiptDocument(result.payment, identity, "000042"));
    expect(await extractPdfText(pdf)).toContain("TX-871");
  });

  it("queries signed-in data for the exact studio, client, payment, bill and refund lineage", async () => {
    respond({ visit_external_payments: [splitPayment], sale_tax_lines: [saleTax], payment_refunds: [refund] });
    const result = await loadOwnerRecordedPaymentReceipt(external);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.payment).toMatchObject({
      amountCents: 5000, currency: "cad", netCents: 3800, refundedCents: 1200, recordedAt: recorded, confirmedAt: confirmed,
      visitBill: { id: billId, totalCents: 11300 },
      tax: { subtotalCents: 10000, taxCents: 1300, taxDate: "2026-03-07", lines: [{ label: "HST", rateMilliPct: 13000 }] },
      refunds: [{ id: refund.id, amountCents: 1200, reversedTaxCents: 200, confirmedAt: returned }],
    });
    const query = requests("visit_external_payments")[0]?.searchParams;
    expect(query?.get("select")).toContain("appointments!visit_external_payments_appointment_fk!inner");
    expect(query?.get("select")).toContain("visit_bills!visit_external_payments_bill_id_fkey!inner");
    expect(query?.get("studio_id")).toBe(`eq.${studioId}`);
    expect(query?.get("appointment.studio_id")).toBe(`eq.${studioId}`);
    expect(query?.get("appointment.client_id")).toBe(`eq.${clientId}`);
    expect(query?.get("bill.studio_id")).toBe(`eq.${studioId}`);
    expect(query?.get("id")).toBe(`eq.${paymentId}`);
    expect(query?.get("state")).toBe("eq.confirmed");
    expect(query?.get("voided_at")).toBe("is.null");
    expect(query?.get("confirmed_at")).toBe("not.is.null");
    const tax = requests("sale_tax_lines")[0]?.searchParams;
    expect(tax?.get("sale_kind")).toBe("eq.visit_bill");
    expect(tax?.get("sale_id")).toBe(`eq.${billId}`);
    expect(tax?.get("studio_id")).toBe(`eq.${studioId}`);
    const returns = requests("payment_refunds")[0]?.searchParams;
    expect(returns?.get("studio_id")).toBe(`eq.${studioId}`);
    expect(returns?.get("appointment_id")).toBe(`eq.${appointmentId}`);
    expect(returns?.get("external_payment_id")).toBe(`eq.${paymentId}`);
  });

  it.each([
    { state: "pending_confirmation", confirmed_at: null },
    { state: "voided", voided_at: confirmed },
    { confirmed_at: null },
    { confirmed_at: "invalid" },
    { amount_cents: 0 },
    { currency: "unknown" },
    { method: "still_owes" },
    { id: uid(99) },
    { appointment: { ...payment.appointment, client_id: uid(99) } },
    { appointment: { ...payment.appointment, studio_id: uid(99) } },
    { bill: { ...bill, appointment_id: uid(99) } },
    { bill: { ...bill, id: uid(99) } },
  ])("rejects uncertain or out-of-scope split records (%j)", async (change) => {
    respond({ visit_external_payments: [{ ...splitPayment, ...change }] });
    await expect(loadOwnerRecordedPaymentReceipt(external)).resolves.toEqual({ ok: false, reason: "not_viewable" });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([{ superseded_at: confirmed }, { method: "still_owes" }])(
    "rejects a legacy record that does not represent a current collected outcome (%j)", async (change) => {
      respond({ appointment_settlements: [{ ...settledPayment, ...change }] });
      await expect(loadOwnerRecordedPaymentReceipt(legacy)).resolves.toEqual({ ok: false, reason: "not_viewable" });
      const query = requests("appointment_settlements")[0]?.searchParams;
      expect(query?.get("select")).toContain("appointments!appointment_settlements_appointment_same_studio_fk!inner");
      expect(query?.get("superseded_at")).toBe("is.null");
    },
  );

  it("preserves the separate sale tax snapshot when the settlement itself was assessed", async () => {
    respond({
      appointment_settlements: [{ ...settledPayment, amount_cents: 11300, ...taxSnapshot }],
      sale_tax_lines: [saleTax],
    });
    const result = await loadOwnerRecordedPaymentReceipt(legacy);
    if (!result.ok) throw new Error(result.reason);
    const tax = requests("sale_tax_lines")[0]?.searchParams;
    expect(tax?.get("sale_kind")).toBe("eq.settlement");
    expect(tax?.get("sale_id")).toBe(`eq.${paymentId}`);
    const document = buildRecordedPaymentReceiptDocument(result.payment, identity, "000042");
    expect(document.detailRows).toContainEqual({ label: "HST (13%)", value: "$13.00 CAD", monospace: false });
    expect(document.detailRows.some((row) => row.label === "Visit total")).toBe(false);
  });

  it.each([
    { status: "pending_stripe" },
    { confirmed_at: null },
    { amount_cents: 5001 },
    { currency: "usd" },
    { reversed_tax_cents: 1201 },
  ])("rejects a mismatched or uncertain refund (%j)", async (change) => {
    respond({ visit_external_payments: [splitPayment], sale_tax_lines: [saleTax], payment_refunds: [{ ...refund, ...change }] });
    await expect(loadOwnerRecordedPaymentReceipt(external)).resolves.toEqual({ ok: false, reason: "not_viewable" });
  });

  it("bounds restored tax by the original sale and preserves the payment-time snapshot", async () => {
    const historical = { ...bill, supersedes_id: uid(10), total_cents: 500, subtotal_cents: 500, tax_cents: 0 };
    const tables = {
      visit_external_payments: [{ ...splitPayment, method: "paid_cash", amount_cents: 450, bill: historical }],
      sale_tax_lines: [],
      payment_refunds: [{ ...refund, amount_cents: 450, reversed_tax_cents: 1 }],
    };
    const original = { ...bill, id: uid(11), total_cents: 1001, subtotal_cents: 1000, tax_cents: 1 };
    respond({ ...tables, visit_bills: [original] });
    expect(await loadOwnerRecordedPaymentReceipt(external)).toMatchObject({
      ok: true, payment: { netCents: 0, visitBill: { id: billId, totalCents: 500 },
        tax: { taxCents: 0 }, refunds: [{ reversedTaxCents: 1 }] },
    });
    const query = requests("visit_bills")[0]?.searchParams;
    expect(query?.get("studio_id")).toBe(`eq.${studioId}`);
    expect(query?.get("appointment_id")).toBe(`eq.${appointmentId}`);
    expect(query?.get("supersedes_id")).toBe("is.null");
    for (const visit_bills of [[], [{ ...original, subtotal_cents: 1001, tax_cents: 0 }],
      [{ ...original, currency: "usd" }], [{ ...original, tax_settings_id: uid(12) }]]) {
      respond({ ...tables, visit_bills });
      expect(await loadOwnerRecordedPaymentReceipt(external)).toEqual({ ok: false, reason: "not_viewable" });
    }
  });

  it("distinguishes an empty owner-authorized read from data unavailability", async () => {
    respond({ appointment_settlements: [] });
    await expect(loadOwnerRecordedPaymentReceipt(legacy)).resolves.toEqual({ ok: false, reason: "not_found" });
    respond({ visit_external_payments: [splitPayment], sale_tax_lines: [saleTax], payment_refunds: Response.json({ code: "42501" }, { status: 403 }) });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(loadOwnerRecordedPaymentReceipt(external)).resolves.toEqual({ ok: false, reason: "read_failed" });
      expect(log).toHaveBeenCalledWith(expect.stringContaining("42501"));
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    [1200, "$38.00 CAD", "$12.00 CAD of this payment was refunded."],
    [5000, "$0.00 CAD", "This payment was refunded in full."],
  ])("renders a truthful PDF including the original payment and %s cents returned", async (amount_cents, retained, wording) => {
    respond({ visit_external_payments: [splitPayment], sale_tax_lines: [saleTax], payment_refunds: [{ ...refund, amount_cents }] });
    const result = await loadOwnerRecordedPaymentReceipt(external);
    if (!result.ok) throw new Error(result.reason);
    const document = buildRecordedPaymentReceiptDocument(result.payment, identity, "000042");
    expect(document.detailRows).toContainEqual({ label: "Paid after refund", value: retained, monospace: false });
    expect(document.detailRows).toContainEqual({ label: "HST (13%)", value: "$13.00 CAD", monospace: false });
    expect(document.taxDisclaimer).toContain("whole visit");
    const bytes = await renderReceiptPdf(document);
    expect(await pdfPageCount(bytes)).toBe(1);
    const text = (await extractPdfText(bytes)).replace(/\s+/g, " ");
    for (const value of [wording, "Date:", "Refunded:", "$50.00 CAD", retained, "$113.00 CAD", "$13.00 CAD", "$2.00 CAD", "HST"]) {
      expect(text).toContain(value);
    }
  });
});

describe("owner list of recorded payment originals", () => {
  const recent = { ...owner, studioTimezone: "UTC", period: { kind: "recent" as const } };

  it("merges recent records from both sources by the evidence date, with references that distinguish the source", async () => {
    const otherAppointment = { ...payment.appointment, id: uid(11) };
    respond({
      appointment_settlements: [{ ...settledPayment, appointment_id: otherAppointment.id, appointment: otherAppointment }],
      visit_external_payments: [splitPayment],
    });
    const result = await loadOwnerRecordedPaymentReceipts(recent);
    expect(result.ok && result.rows.map(({ source, id }) => [source, id])).toEqual([
      ["visit_external_payment", paymentId], ["settlement", paymentId],
    ]);
    expect(requests("appointment_settlements")[0]?.searchParams.get("order")).toBe("recorded_at.desc,id.desc");
    expect(requests("visit_external_payments")[0]?.searchParams.get("order")).toBe("confirmed_at.desc,id.desc");
    expect(requests("visit_external_payments")[0]?.searchParams.get("limit")).toBe("10");
  });

  it("ranks a corrected payment by the day the money was received, before the limit", async () => {
    const day = (n: number) => `2026-04-${String(n).padStart(2, "0")}T15:00:00Z`;
    const visit = (i: number) => ({ appointment_id: uid(600 + i), appointment: { ...payment.appointment, id: uid(600 + i) } });
    const corrected = Array.from({ length: 10 }, (_, i) => ({ ...settledPayment, ...visit(i), id: uid(700 + i), recorded_at: day(28), received_at: `2026-01-${String(i + 1).padStart(2, "0")}T15:00:00Z` }));
    const received = { ...settledPayment, ...visit(20), id: uid(720), recorded_at: day(28), received_at: day(9) };
    const plain = Array.from({ length: 10 }, (_, i) => ({ ...settledPayment, ...visit(30 + i), id: uid(730 + i), recorded_at: day(i + 1), received_at: null }));
    respond({ appointment_settlements: [...corrected, ...plain, received], visit_external_payments: [] });
    const result = await loadOwnerRecordedPaymentReceipts(recent);
    expect(result.ok && result.rows.map((row) => row.recordedAt)).toEqual([10, 9, 9, 8, 7, 6, 5, 4, 3, 2].map(day));
    expect(result.ok && result.rows.some((row) => row.id === received.id)).toBe(true);
  });

  it("fails closed when the two sources claim the same visit", async () => {
    const both = { appointment_settlements: [settledPayment], visit_external_payments: [splitPayment] };
    respond({ ...both, visit_bills: [{ appointment_id: settledPayment.appointment_id, opening_settlement_id: null }] });
    await expect(loadOwnerRecordedPaymentReceipts(recent)).resolves.toEqual({ ok: false, reason: "not_viewable" });
  });

  it("lists a part payment and the payment on its balance bill", async () => {
    respond({
      appointment_settlements: [settledPayment], visit_external_payments: [splitPayment],
      visit_bills: [{ appointment_id: settledPayment.appointment_id, opening_settlement_id: settledPayment.id }],
    });
    const result = await loadOwnerRecordedPaymentReceipts(recent);
    expect(result.ok && result.rows.map((row) => row.source).sort()).toEqual(["settlement", "visit_external_payment"]);
  });

  it("paginates all rows and checks exact local dates across the clocks changing", async () => {
    const visits = Array.from({ length: 501 }, (_, i) => ({
      ...splitPayment, id: uid(100 + i), confirmed_at: i === 500 ? "2026-03-08T04:59:59Z" : confirmed,
    }));
    respond({ appointment_settlements: [], visit_external_payments: visits });
    const result = await loadOwnerRecordedPaymentReceipts({
      ...recent, studioTimezone: "America/Toronto",
      period: { kind: "custom", startLocal: "2026-03-08", endLocalExclusive: "2026-03-09" },
    });
    expect(result.ok && result.rows.length).toBe(500);
    const reads = requests("visit_external_payments");
    expect(reads.map((url) => url.searchParams.get("offset"))).toEqual(["0", "499"]);
    expect(reads[0]?.searchParams.getAll("confirmed_at")).toEqual(["not.is.null", "gte.2026-03-07T00:00:00Z", "lt.2026-03-10T00:00:00Z"]);
  });
});
