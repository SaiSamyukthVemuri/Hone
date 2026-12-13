import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { buildReceiptDocument } from "@/lib/billing/receipt-document";
import { receiptDownloadHref, selectedReceiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { GET } from "@/app/(app)/clients/[id]/receipts/[attemptId]/download/route";
import { POST } from "@/app/(app)/clients/[id]/receipts/download/route";

const mocks = vi.hoisted(() => ({ identity: vi.fn(), load: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.identity }));
vi.mock("@/lib/billing/payment-receipt-view", () => ({ loadPaymentReceiptView: mocks.load }));

const studioId = "11111111-1111-4111-8111-111111111111";
const clientId = "22222222-2222-4222-8222-222222222222";
const attemptId = "33333333-3333-4333-8333-333333333333";
const secondAttemptId = "aaaaaaaa-4444-4444-8444-444444444444";
const get = (id = clientId) => GET(
  new Request("https://hone.example.test" + receiptDownloadHref(id, attemptId, studioId)),
  { params: Promise.resolve({ id, attemptId }) },
);
const receipt = (id: string, amountCents: number) => ({
  ok: true, document: buildReceiptDocument({
    studioName: "Example Studio", studioContactEmail: null, clientName: "Example Client",
    reasonLabel: "Treatment", amountCents, currencyCode: "CAD",
    paidAt: new Date("2026-12-10T18:00:00Z"), livemode: true,
    settlement: { kind: "card", last4: "4242", stripePaymentIntentId: "pi_" + id, stripeChargeId: null },
  }),
});
const post = (attempts: string[], origin = "https://hone.example.test") => {
  const body = new URLSearchParams();
  for (const id of attempts) body.append("attempt", id);
  return POST(new Request("https://hone.example.test" + selectedReceiptDownloadHref(clientId, studioId), {
    method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body,
  }), { params: Promise.resolve({ id: clientId }) });
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: studioId } });
  mocks.load.mockResolvedValue({ ok: false, reason: "not_viewable" });
});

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
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith({ viewer: { role: "owner" }, studioId, clientId, attemptId });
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

  it("refuses the whole selection if any payment is unavailable", async () => {
    mocks.load.mockResolvedValueOnce(receipt(attemptId, 7500));
    const response = await post([attemptId, secondAttemptId]);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-disposition")).toBeNull();
  });

  it("refuses a cross-origin request before opening a session", async () => {
    expect((await post([attemptId], "https://other.example.test")).status).toBe(403);
    expect(mocks.identity).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });
});
