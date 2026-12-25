import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { type RecordedPaymentDetails } from "@/lib/billing/recorded-payment-receipt";
import { buildReceiptDocument } from "@/lib/billing/receipt-document";
import * as pdfRenderer from "@/lib/billing/receipt-pdf";
import { receiptDownloadHref, selectedReceiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { GET } from "@/app/(app)/clients/[id]/receipts/[attemptId]/download/route";
import { POST } from "@/app/(app)/clients/[id]/receipts/download/route";

import { extractPdfText } from "./helpers/pdf-text";

const mocks = vi.hoisted(() => ({
  identity: vi.fn(), load: vi.fn(), periodRows: vi.fn(), collection: vi.fn(),
  recordedRows: vi.fn(), recordedCollection: vi.fn(), recordedIdentity: vi.fn(),
}));
vi.mock("@/lib/billing/receipt-number-issue", () => ({
  issueReceipts: async (_studio: string, refs: Array<{ source: string; id: string }>) =>
    new Map(refs.map((ref, index) => [`${ref.source}:${ref.id.toLowerCase()}`, { number: String(index + 1).padStart(6, "0"), snapshot: null, state: "current" }])),
}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.identity }));
vi.mock("@/lib/billing/payment-receipt-view", () => ({ loadPaymentReceiptView: mocks.load, loadPaymentReceiptCollectionView: mocks.collection }));
vi.mock("@/lib/billing/owner-card-receipts", () => ({ loadOwnerCardReceipts: mocks.periodRows }));
vi.mock("@/lib/billing/owner-recorded-payment-receipts", () => ({
  loadOwnerRecordedPaymentReceipts: mocks.recordedRows, loadOwnerRecordedPaymentCollection: mocks.recordedCollection,
}));
vi.mock("@/lib/billing/owner-recorded-payment-receipt-view", () => ({ readRecordedPaymentReceiptIdentity: mocks.recordedIdentity }));

const studioId = "11111111-1111-4111-8111-111111111111";
const clientId = "22222222-2222-4222-8222-222222222222";
const attemptId = "33333333-3333-4333-8333-333333333333";
const secondAttemptId = "aaaaaaaa-4444-4444-8444-444444444444";
const recordedReference = { source: "visit_external_payment", id: attemptId } as const;
const recordedPayment: RecordedPaymentDetails = {
  ...recordedReference, appointmentId: secondAttemptId, method: "paid_cash", amountCents: 5000, currency: "cad",
  recordedAt: "2024-12-10T18:00:00.000Z", confirmedAt: "2024-12-10T18:01:00.000Z",
  refundedCents: 1000, netCents: 4000, tax: null, visitBill: null,
  refunds: [{ id: secondAttemptId, amountCents: 1000, reversedTaxCents: null, confirmedAt: "2025-01-02T18:00:00.000Z" }],
};
const get = (id = clientId) => GET(
  new Request("https://hone.example.test" + receiptDownloadHref(id, attemptId, studioId)),
  { params: Promise.resolve({ id, attemptId }) },
);
const receipt = (id: string, amountCents: number, currencyCode = "CAD", paidAt = new Date("2024-12-10T18:00:00Z")) => ({
  ok: true, document: buildReceiptDocument({
    studioName: "Example Studio", studioContactEmail: null, clientName: "Example Client",
    reasonLabel: "Treatment", amountCents, currencyCode,
    paidAt, livemode: true,
    settlement: { kind: "card", last4: "4242", stripePaymentIntentId: "pi_" + id, stripeChargeId: null },
  }),
});
const post = (attempts: string[], origin = "https://hone.example.test") => {
  const body = new URLSearchParams();
  for (const id of attempts) body.append("attempt", id);
  return submit(body, origin);
};
const appOrigin = "https://hone.example.test";
const submit = (body: URLSearchParams, origin: string | null = appOrigin, routingOrigin = appOrigin) => POST(
  new Request(routingOrigin + selectedReceiptDownloadHref(clientId, studioId), {
    method: "POST", headers: {
      ...(origin === null ? {} : { origin }),
      "content-type": "application/x-www-form-urlencoded",
    }, body,
  }), { params: Promise.resolve({ id: clientId }) },
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", appOrigin);
  mocks.identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: studioId, timezone: "America/Toronto" } });
  mocks.load.mockResolvedValue({ ok: false, reason: "not_viewable" });
  mocks.recordedRows.mockResolvedValue({ ok: true, rows: [] });
  mocks.recordedCollection.mockResolvedValue({ ok: true, payments: [recordedPayment] });
  mocks.recordedIdentity.mockResolvedValue({ ok: true, identity: {
    studioName: "Example Studio", studioContactEmail: null, clientName: "Example Client", documentClientName: null, timezone: "America/Toronto",
  } });
});

afterEach(() => vi.unstubAllEnvs());

describe("owner card receipt downloads", () => {
  it("returns a private PDF through the existing receipt loader and renderer", async () => {
    mocks.load.mockResolvedValue(receipt(attemptId, 7500));
    const result = await get();
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("application/pdf");
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("content-disposition")).toBe('attachment; filename="payment-receipt.pdf"');
    expect(await result.text()).toMatch(/^%PDF-/);
    expect(mocks.identity).toHaveBeenCalledWith({ pageStudioId: studioId });
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith({ viewer: { role: "owner" }, studioId, clientId, attemptId, includeRefunds: true });
  });

  it.each(["practitioner", "receptionist"])("refuses a %s before attempting to read payment records", async (role) => {
    mocks.identity.mockResolvedValue({ practitioner: { role }, studio: { id: studioId } });
    expect((await get()).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("refuses a stale studio before reading payment records", async () => {
    mocks.identity.mockRejectedValue(new IdentityRefusalError("studio-switched", "Changed studios"));
    expect((await get()).status).toBe(409);
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("refuses a malformed identifier before reading payment records", async () => {
    expect((await get("bad-client-id")).status).toBe(404);
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it.each(["not_found", "not_viewable"])("refuses attempts the trusted loader reports as %s", async (reason) => {
    mocks.load.mockResolvedValue({ ok: false, reason });
    const result = await get();
    expect(result.status).toBe(404);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("content-disposition")).toBeNull();
  });
});

describe("selected card receipts", () => {
  it("includes each verified card receipt once, even when an ID is submitted twice", async () => {
    mocks.load.mockResolvedValueOnce(receipt(attemptId, 7500)).mockResolvedValueOnce(receipt(secondAttemptId, 5000));
    const response = await post([attemptId, secondAttemptId.toUpperCase(), secondAttemptId]);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const pdf = await PDFDocument.load(await response.arrayBuffer());
    expect(pdf.getPageCount()).toBe(2);
    expect(mocks.load.mock.calls.map(([scope]) => scope.attemptId)).toEqual([attemptId, secondAttemptId]);
  });

  it("includes each selected card and recorded payment once even when their table IDs match", async () => {
    const body = new URLSearchParams([["attempt", attemptId], ["recorded", `visit_external_payment:${attemptId}`], ["recorded", `visit_external_payment:${attemptId.toUpperCase()}`]]);
    mocks.load.mockResolvedValue(receipt(attemptId, 7500));
    const response = await submit(body);
    expect(response.status).toBe(200);
    expect((await PDFDocument.load(await response.arrayBuffer())).getPageCount()).toBe(2);
    expect(mocks.recordedCollection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ references: [recordedReference] }));
    expect(mocks.recordedIdentity).toHaveBeenCalledExactlyOnceWith(studioId, clientId);
  });

  it("rejects malformed or unavailable selected recorded payments without emitting a partial PDF", async () => {
    expect((await submit(new URLSearchParams({ recorded: `provider:${attemptId}` }))).status).toBe(400);
    expect(mocks.recordedCollection).not.toHaveBeenCalled();
    mocks.recordedCollection.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    mocks.load.mockResolvedValue(receipt(attemptId, 7500));
    const response = await submit(new URLSearchParams({ attempt: attemptId, recorded: `visit_external_payment:${secondAttemptId}` }));
    expect(response.status).toBe(404);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(mocks.recordedIdentity).not.toHaveBeenCalled();
  });

  it("refuses the whole selection if any payment is unavailable", async () => {
    mocks.load.mockResolvedValueOnce(receipt(attemptId, 7500));
    const response = await post([attemptId, secondAttemptId]);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-disposition")).toBeNull();
  });

  it("accepts the configured app origin when Next supplies a synthetic request URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "http://127.0.0.1:3111/");
    mocks.load.mockResolvedValue(receipt(attemptId, 7500));
    const result = await submit(new URLSearchParams({ attempt: attemptId }), "http://127.0.0.1:3111", "http://n");
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("application/pdf");
    expect(mocks.identity).toHaveBeenCalledWith({ pageStudioId: studioId });
  });

  it("accepts the Vercel preview origin when the app origin is unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", undefined);
    vi.stubEnv("VERCEL_URL", "preview.example.test");
    mocks.load.mockResolvedValue(receipt(attemptId, 7500));
    const result = await submit(new URLSearchParams({ attempt: attemptId }), "https://preview.example.test", "http://n");
    expect(result.status).toBe(200);
  });

  it.each([null, "null", "https://other.example.test", "http://n"])("refuses an Origin of %s before opening a session", async (origin) => {
    const result = await submit(new URLSearchParams({ attempt: attemptId }), origin, "http://n");
    expect(result.status).toBe(403);
    expect(mocks.identity).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });
});


describe("period-wide card receipts", () => {
  const original = receipt(attemptId, 7500).document;
  const replacement = receipt(secondAttemptId, 5000, "USD").document;

  beforeEach(() => {
    mocks.periodRows.mockResolvedValue({ ok: true, rows: [{ id: attemptId }, { id: secondAttemptId }] });
    mocks.collection.mockResolvedValue({ ok: true, documents: [original, replacement] });
  });

  it.each([
    [{ receipt_period: "month", receipt_month: "2024-12" }, { kind: "month", startLocal: "2024-12-01", endLocalExclusive: "2025-01-01" }],
    [{ receipt_period: "year", receipt_year: "2024" }, { kind: "year", startLocal: "2024-01-01", endLocalExclusive: "2025-01-01" }],
    [{ receipt_period: "custom", receipt_from: "2024-12-10", receipt_to: "2024-12-10" }, { kind: "custom", startLocal: "2024-12-10", endLocalExclusive: "2024-12-11" }],
    [{ receipt_period: "history" }, { kind: "history" }],
  ] as const)("downloads all original charges in %j as private separate pages", async (fields, period) => {
    const response = await submit(new URLSearchParams(Object.entries(fields)));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="period-payment-receipts.pdf"');
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2);
    const text = await extractPdfText(bytes);
    expect(text.match(/\$75\.00 CAD/g)).toHaveLength(1);
    expect(text.match(/\$50\.00 USD/g)).toHaveLength(1);
    expect(text).not.toContain("pi_");
    expect(mocks.identity).toHaveBeenCalledExactlyOnceWith({ pageStudioId: studioId });
    expect(mocks.periodRows).toHaveBeenCalledExactlyOnceWith({ viewer: { role: "owner" }, studioId, clientId, studioTimezone: "America/Toronto", period });
    expect(mocks.collection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ studioId, clientId, attemptIds: [attemptId, secondAttemptId] }));
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it.each([
    new URLSearchParams({ receipt_period: "recent" }),
    new URLSearchParams({ receipt_period: "custom", receipt_from: "2024-12-10", receipt_to: "2024-12-09" }),
    new URLSearchParams({ receipt_period: "history", attempt: attemptId }),
    new URLSearchParams([["receipt_period", "month"], ["receipt_period", "history"]]),
  ])("rejects an invalid or ambiguous scope before reading receipts", async (body) => {
    const result = await submit(body);
    expect(result.status).toBe(400);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.periodRows).not.toHaveBeenCalled();
  });

  it("refuses oversized and incomplete reads instead of returning a partial PDF", async () => {
    const body = new URLSearchParams({ receipt_period: "history" });
    mocks.periodRows.mockResolvedValueOnce({ ok: true, rows: Array.from({ length: 501 }, () => ({ id: attemptId })) });
    expect((await submit(body)).status).toBe(413);
    expect(mocks.collection).not.toHaveBeenCalled();
    mocks.periodRows.mockResolvedValueOnce({ ok: false, reason: "read_failed" });
    expect((await submit(body)).status).toBe(503);
    expect(mocks.collection).not.toHaveBeenCalled();
    mocks.collection.mockResolvedValueOnce({ ok: true, documents: [original] });
    const response = await submit(body);
    expect(response.status).toBe(503);
    expect(response.headers.get("content-disposition")).toBeNull();
  });

  it("includes verified studio-recorded payment and refund amounts with card receipts for the same period", async () => {
    mocks.recordedRows.mockResolvedValueOnce({ ok: true, rows: [recordedPayment] });
    const response = await submit(new URLSearchParams({ receipt_period: "custom", receipt_from: "2024-12-10", receipt_to: "2024-12-10" }));
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(3);
    const text = await extractPdfText(bytes);
    expect(text).toContain("Thank you for your payment of $50.00 CAD");
    expect(text).toContain("$10.00 CAD");
    expect(text).toContain("$40.00 CAD");
  });

  it("refuses the whole period when records are missing from the exact read", async () => {
    mocks.recordedRows.mockResolvedValueOnce({ ok: true, rows: [recordedPayment] });
    mocks.recordedCollection.mockResolvedValueOnce({ ok: true, payments: [] });
    const response = await submit(new URLSearchParams({ receipt_period: "history" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(mocks.recordedIdentity).not.toHaveBeenCalled();
  });

  it("downloads every verified part of a selected visit across payment dates", async () => {
    const visitId = recordedPayment.appointmentId;
    mocks.periodRows.mockResolvedValueOnce({ ok: true, rows: [{ id: attemptId, appointment_id: visitId }] });
    mocks.collection.mockResolvedValueOnce({ ok: true, documents: [original] });
    mocks.recordedRows.mockResolvedValueOnce({ ok: true, rows: [recordedPayment] });
    const body = new URLSearchParams([["visit", visitId], ["visit", visitId.toUpperCase()]]);
    const response = await submit(body);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="visit-payment-receipts.pdf"');
    expect((await PDFDocument.load(await response.arrayBuffer())).getPageCount()).toBe(2);
    for (const reader of [mocks.periodRows, mocks.recordedRows]) {
      expect(reader).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ clientId, studioId, appointmentIds: [visitId], period: { kind: "history" } }));
    }
  });

  it("refuses the whole selected visit set if any visit has no authorized payment", async () => {
    mocks.periodRows.mockResolvedValueOnce({ ok: true, rows: [{ id: attemptId, appointment_id: attemptId }] });
    const response = await submit(new URLSearchParams([["visit", attemptId], ["visit", secondAttemptId]]));
    expect(response.status).toBe(404);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(mocks.collection).not.toHaveBeenCalled();
  });

  it("refuses an unusually large rendered PDF before returning it", async () => {
    const render = vi.spyOn(pdfRenderer, "renderReceiptCollectionPdf").mockResolvedValue(new Uint8Array(4_000_001));
    try {
      const response = await submit(new URLSearchParams({ receipt_period: "history" }));
      expect(response.status).toBe(413);
      expect(response.headers.get("content-disposition")).toBeNull();
    } finally {
      render.mockRestore();
    }
  });

  it("rejects a charge whose paid date moved outside the requested period", async () => {
    mocks.collection.mockResolvedValue({ ok: true, documents: [original, receipt(secondAttemptId, 5000, "USD", new Date("2024-12-11T05:00:00Z")).document] });
    const response = await submit(new URLSearchParams({ receipt_period: "custom", receipt_from: "2024-12-10", receipt_to: "2024-12-10" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("content-disposition")).toBeNull();
  });

  it("checks the request origin and session owner role before reading a period", async () => {
    const body = new URLSearchParams({ receipt_period: "history" });
    expect((await submit(body, "https://other.example.test")).status).toBe(403);
    expect(mocks.identity).not.toHaveBeenCalled();
    mocks.identity.mockResolvedValue({ practitioner: { role: "practitioner" }, studio: { id: studioId, timezone: "America/Toronto" } });
    expect((await submit(body)).status).toBe(403);
    expect(mocks.periodRows).not.toHaveBeenCalled();
  });
});
