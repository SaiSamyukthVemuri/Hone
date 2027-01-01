import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(),
  not: vi.fn(), in: vi.fn(), neq: vi.fn(), gte: vi.fn(), lt: vi.fn(), order: vi.fn(), limit: vi.fn(), range: vi.fn(),
  recorded: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/billing/owner-recorded-payment-receipts", () => ({ loadOwnerRecordedPaymentReceipts: mocks.recorded }));

import { renderOwnerReceipts } from "@/components/payment/owner-card-receipts";
import { loadOwnerCardReceipts, type ReceiptListRow } from "@/lib/billing/owner-card-receipts";
import { resolveReceiptPeriod } from "@/lib/billing/receipt-period";

const studioId = "10000000-0000-4000-8000-000000000001";
const clientId = "20000000-0000-4000-8000-000000000002";
const attemptId = "30000000-0000-4000-8000-000000000003";
const owner = { viewer: { role: "owner" }, studioId, clientId };
const visitId = "40000000-0000-4000-8000-000000000004";
const chargedAt = "2026-12-13T01:00:00.000Z";
const recordedRow = {
  id: attemptId, appointmentId: visitId, source: "visit_external_payment", method: "paid_e_transfer", amountCents: 5000,
  currency: "cad", recordedAt: chargedAt, confirmedAt: "2026-12-13T19:00:00.000Z",
};
const loadArgs = { ...owner, studioTimezone: "UTC", period: { kind: "recent" as const } };
const renderArgs = { ...owner, studioTimezone: "UTC", params: {}, filterAction: `/clients/${clientId}`, navigation: { tab: "billing" } };
const receiptRows = (length: number): ReceiptListRow[] => Array.from({ length }, (_, i) => ({
  id: `30000000-0000-4000-8000-${String(length - i).padStart(12, "0")}`,
  appointment_id: visitId,
  charge_reason: "session_payment",
  amount_cents: 2_500,
  currency: "cad",
  charged_at: chargedAt,
}));

beforeEach(() => {
  vi.resetAllMocks();
  const query = {
    select: mocks.select, eq: mocks.eq, in: mocks.in, not: mocks.not, neq: mocks.neq, gte: mocks.gte, lt: mocks.lt,
    order: mocks.order, limit: mocks.limit, range: mocks.range,
  };
  mocks.createClient.mockResolvedValue({ from: mocks.from });
  mocks.from.mockReturnValue(query);
  for (const step of [mocks.select, mocks.eq, mocks.in, mocks.not, mocks.neq, mocks.gte, mocks.lt, mocks.order]) step.mockReturnValue(query);
  mocks.limit.mockResolvedValue({ data: [], error: null });
  mocks.recorded.mockResolvedValue({ ok: true, rows: [] });
});

describe("owner card receipt list", () => {
  it("refuses practitioners and malformed scope before opening a database session", async () => {
    const staff = { viewer: { role: "practitioner" } };
    await expect(loadOwnerCardReceipts({ ...loadArgs, ...staff })).resolves.toEqual({ ok: false, reason: "not_authorized" });
    expect(await renderOwnerReceipts({ ...renderArgs, ...staff })).toBeNull();
    await expect(loadOwnerCardReceipts({ ...loadArgs, clientId: "invalid" })).resolves.toEqual({ ok: false, reason: "not_authorized" });
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.recorded).not.toHaveBeenCalled();
  });

  it("requests only the newest 10 eligible charges scoped to the studio and client", async () => {
    expect(await loadOwnerCardReceipts(loadArgs)).toEqual({ ok: true, rows: [] });
    expect(mocks.from).toHaveBeenCalledWith("payment_charge_attempts");
    expect(mocks.select).toHaveBeenCalledWith("id, appointment_id, charge_reason, amount_cents, currency, charged_at", undefined);
    expect(mocks.eq.mock.calls).toEqual([
      ["studio_id", studioId], ["client_id", clientId], ["status", "succeeded"], ["stripe_livemode", true],
    ]);
    expect(mocks.not.mock.calls).toEqual([
      ["stripe_payment_intent_id", "is", null], ["charged_at", "is", null],
    ]);
    expect(mocks.neq).toHaveBeenCalledWith("stripe_payment_intent_id", "");
    expect(mocks.order.mock.calls).toEqual([
      ["charged_at", { ascending: false }], ["id", { ascending: false }],
    ]);
    expect(mocks.limit).toHaveBeenCalledWith(10);
  });

  it("renders the original amount, charged date in the studio timezone, and a scoped download", async () => {
    mocks.limit.mockResolvedValue({
      data: [{ id: attemptId, charge_reason: "session_payment", amount_cents: 6500, currency: "cad", charged_at: chargedAt }],
      error: null,
    });
    const markup = renderToStaticMarkup(await renderOwnerReceipts({ ...renderArgs, studioTimezone: "America/Toronto" }));
    expect(markup).toContain("Original payment amounts");
    expect(markup).toContain(`dateTime="${chargedAt}">Dec 12, 2026</time> · $65.00 CAD`);
    expect(markup).toContain(`href="/clients/${clientId}/receipts/${attemptId}/download?page_studio=${studioId}"`);
    expect(markup).toContain("Download PDF for Session payment, $65.00 CAD, Dec 12, 2026");
    expect(markup).toContain(`action="/clients/${clientId}/receipts/download?page_studio=${studioId}"`);
    expect(markup).toContain("Download selected receipts");
  });

  it("distinguishes no receipts from an unavailable read", async () => {
    const props = renderArgs;
    expect(renderToStaticMarkup(await renderOwnerReceipts(props))).toContain("No receipts yet.");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.limit.mockResolvedValue({ data: null, error: { code: "PGRST000" } });
      const markup = renderToStaticMarkup(await renderOwnerReceipts(props));
      expect(markup).toContain("Receipts are temporarily unavailable.");
      expect(markup).not.toContain("Download PDF");
    } finally {
      log.mockRestore();
    }
  });

  it("renders both receipt sources in date order and gives each a distinct download and selection", async () => {
    mocks.limit.mockResolvedValue({ data: [{ ...receiptRows(1)[0], id: attemptId }], error: null });
    mocks.recorded.mockResolvedValue({ ok: true, rows: [recordedRow] });
    const markup = renderToStaticMarkup(await renderOwnerReceipts(renderArgs));
    expect(mocks.recorded).toHaveBeenCalledExactlyOnceWith(loadArgs);
    expect(markup.indexOf("E-transfer")).toBeLessThan(markup.indexOf("Session payment"));
    expect(markup).toContain("Studio-recorded");
    mocks.recorded.mockResolvedValue({ ok: true, rows: [{ ...recordedRow, source: "settlement", method: "waived" }] });
    expect(renderToStaticMarkup(await renderOwnerReceipts(renderArgs))).toContain("$50.00 CAD waived");
    expect(markup).toContain(`name="recorded" value="visit_external_payment:${attemptId}"`);
    expect(markup).toContain(`name="attempt" value="${attemptId}"`);
    expect(markup.match(new RegExp(`name="visit" value="${visitId}"`, "g"))).toHaveLength(1);
    expect(markup).toContain("Download visit receipts");
    expect(markup).toContain(`href="/clients/${clientId}/receipts/recorded/visit_external_payment/${attemptId}/download?page_studio=${studioId}"`);
    expect(markup).toContain("Download PDF for E-transfer, $50.00 CAD, Dec 13, 2026");
  });
});


describe("receipt periods", () => {
  const today = "2026-12-13";

  it("resolves selectable month, year and inclusive custom dates with exclusive ends", () => {
    expect(resolveReceiptPeriod({ receipt_period: "month", receipt_month: "2025-12" }, today)).toEqual({
      ok: true, period: { kind: "month", startLocal: "2025-12-01", endLocalExclusive: "2026-01-01" },
    });
    expect(resolveReceiptPeriod({ receipt_period: "year", receipt_year: "2024" }, today)).toEqual({
      ok: true, period: { kind: "year", startLocal: "2024-01-01", endLocalExclusive: "2025-01-01" },
    });
    expect(resolveReceiptPeriod({ receipt_period: "custom", receipt_from: "2024-02-29", receipt_to: "2024-02-29" }, today)).toEqual({
      ok: true, period: { kind: "custom", startLocal: "2024-02-29", endLocalExclusive: "2024-03-01" },
    });
    expect(resolveReceiptPeriod({ receipt_period: "history" }, today)).toEqual({ ok: true, period: { kind: "history" } });
    expect(resolveReceiptPeriod({}, today)).toEqual({ ok: true, period: { kind: "recent" } });
  });

  it.each([
    { receipt_period: ["month", "history"], receipt_month: "2026-11" },
    { receipt_period: "month", receipt_month: "2026-13" },
    { receipt_period: "year", receipt_year: "2027" },
    { receipt_period: "custom", receipt_from: "2026-02-29", receipt_to: "2026-03-01" },
    { receipt_period: "custom", receipt_from: "2026-01-02", receipt_to: "2026-01-01" },
    { receipt_period: "custom", receipt_from: "2026-01-01", receipt_to: "2026-12-14" },
  ])("rejects malformed, ambiguous or future dates (%j)", (params) => {
    expect(resolveReceiptPeriod(params, today).ok).toBe(false);
  });

  it("preserves host navigation and does not read when a period is invalid", async () => {
    const markup = renderToStaticMarkup(await renderOwnerReceipts({
      ...renderArgs, params: { receipt_period: "year", receipt_year: "invalid" },
    }));
    expect(markup).toContain('name="tab" value="billing"');
    expect(markup).toContain("Choose a valid receipt year.");
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.recorded).not.toHaveBeenCalled();
  });

  it.each([
    { timezone: "America/Toronto", starts: "2026-03-08T05:00:00Z", prior: "2026-03-08T04:59:59Z", last: "2026-03-09T03:59:59Z", ends: "2026-03-09T04:00:00Z" },
    { timezone: "America/Havana", starts: "2026-03-08T05:00:00Z", prior: "2026-03-08T04:59:59Z", last: "2026-03-09T03:59:59Z", ends: "2026-03-09T04:00:00Z" },
  ])("keeps exact paid-date boundaries across DST in $timezone", async ({ timezone, starts, prior, last, ends }) => {
    const rows = receiptRows(4).map((row, i) => ({ ...row, charged_at: [ends, last, starts, prior][i]! }));
    mocks.range.mockResolvedValue({ data: rows, error: null, count: 4 });
    const period = { kind: "custom" as const, startLocal: "2026-03-08", endLocalExclusive: "2026-03-09" };
    expect(await loadOwnerCardReceipts({ ...loadArgs, studioTimezone: timezone, period })).toEqual({ ok: true, rows: rows.slice(1, 3) });
    expect(mocks.gte).toHaveBeenCalledWith("charged_at", "2026-03-07T00:00:00Z");
    expect(mocks.lt).toHaveBeenCalledWith("charged_at", "2026-03-10T00:00:00Z");
  });

  it("loads and scopes every page of full history with no duplicate at a tied date", async () => {
    const rows = receiptRows(1_002);
    mocks.range.mockImplementation(async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null, count: from === 0 ? rows.length : null }));
    expect(await loadOwnerCardReceipts({ ...loadArgs, period: { kind: "history" } })).toEqual({ ok: true, rows });
    expect(mocks.range.mock.calls).toEqual([[0, 499], [499, 998], [998, 1497]]);
    expect(mocks.eq.mock.calls.filter(([column]) => column === "studio_id")).toEqual(Array(3).fill(["studio_id", studioId]));
    expect(mocks.eq.mock.calls.filter(([column]) => column === "client_id")).toEqual(Array(3).fill(["client_id", clientId]));
    expect(mocks.gte).not.toHaveBeenCalled();
  });

  it("refuses an unavailable later page, an incomplete result and an oversized period", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const request = { ...loadArgs, period: { kind: "history" as const } };
    try {
      mocks.range.mockResolvedValueOnce({ data: receiptRows(500), error: null, count: 510 })
        .mockResolvedValueOnce({ data: null, error: { code: "PGRST000" }, count: null });
      expect(await loadOwnerCardReceipts(request)).toEqual({ ok: false, reason: "read_failed" });
      mocks.range.mockResolvedValueOnce({ data: receiptRows(499), error: null, count: 510 });
      expect(await loadOwnerCardReceipts(request)).toEqual({ ok: false, reason: "read_failed" });
      mocks.range.mockResolvedValueOnce({ data: receiptRows(500), error: null, count: 10_001 });
      expect(await loadOwnerCardReceipts(request)).toEqual({ ok: false, reason: "too_many" });
    } finally {
      log.mockRestore();
    }
  });
});


it("offers a separately scoped download only for an applied nonempty period", async () => {
  const rows = receiptRows(2).map((row) => ({ ...row, charged_at: "2024-12-13T15:00:00Z" }));
  mocks.limit.mockResolvedValue({ data: rows, error: null });
  expect(renderToStaticMarkup(await renderOwnerReceipts(renderArgs))).not.toContain("Download receipts for");
  mocks.range.mockResolvedValue({ data: rows, error: null, count: 2 });
  const markup = renderToStaticMarkup(await renderOwnerReceipts({
    ...renderArgs, params: { receipt_period: "month", receipt_month: "2024-12" },
  }));
  expect(markup).toContain("Download receipts for December 2024");
  expect(markup).toContain(`action="/clients/${clientId}/receipts/download?page_studio=${studioId}"`);
  expect(markup).toContain('type="hidden" name="receipt_month" value="2024-12"');
  expect(markup).toContain("Download selected receipts");
});

it("offers full receipt history only when both sources returned a complete period within the shared PDF limit", async () => {
  const props = { ...renderArgs, params: { receipt_period: "history" } };
  mocks.range.mockResolvedValue({ data: receiptRows(1), error: null, count: 1 });
  mocks.recorded.mockResolvedValue({ ok: false, reason: "read_failed" });
  const partial = renderToStaticMarkup(await renderOwnerReceipts(props));
  expect(partial).toContain("Some receipts are temporarily unavailable.");
  expect(partial).toContain("Download PDF");
  expect(partial).not.toContain("Download full receipt history");

  mocks.recorded.mockResolvedValue({ ok: true, rows: [recordedRow] });
  expect(renderToStaticMarkup(await renderOwnerReceipts(props))).toContain("Download full receipt history");

  mocks.recorded.mockResolvedValue({ ok: true, rows: receiptRows(500).map((row) => ({ ...recordedRow, id: row.id })) });
  const tooLarge = renderToStaticMarkup(await renderOwnerReceipts(props));
  expect(tooLarge).toContain("Choose a shorter receipt period to download one PDF.");
  expect(tooLarge).not.toContain("Download full receipt history");
});
