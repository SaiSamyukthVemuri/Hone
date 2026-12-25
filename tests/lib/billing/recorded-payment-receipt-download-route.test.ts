import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ practitioner: vi.fn(), load: vi.fn(), createClient: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/billing/receipt-number-issue", () => ({
  issueReceipts: async (_studio: string, refs: Array<{ source: string; id: string }>) =>
    new Map(refs.map((ref, index) => [`${ref.source}:${ref.id.toLowerCase()}`, { number: String(index + 1).padStart(6, "0"), snapshot: null, state: "current" }])),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.practitioner }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/billing/owner-recorded-payment-receipts", () => ({ loadOwnerRecordedPaymentReceipt: mocks.load }));

import { GET } from "@/app/(app)/clients/[id]/receipts/recorded/[source]/[paymentId]/download/route";
import { recordedPaymentReceiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { extractPdfText } from "./helpers/pdf-text";

const studioId = "11111111-1111-4111-8111-111111111111";
const clientId = "22222222-2222-4222-8222-222222222222";
const paymentId = "33333333-aaaa-4333-8333-333333333333";
const source = "visit_external_payment";
const reference = { source, id: paymentId } as const;
const payment = {
  source, id: paymentId, method: "paid_cash", amountCents: 7500, currency: "usd",
  recordedAt: "2026-03-08T02:20:00.000Z", confirmedAt: "2026-03-08T02:20:00.000Z",
  tax: null, visitBill: null, refunds: [], refundedCents: 0, netCents: 7500,
};

function request(params: Parameters<typeof GET>[1]["params"] | null = null) {
  return GET(new Request("https://hone.example.test" + recordedPaymentReceiptDownloadHref(clientId, reference, studioId)), {
    params: params ?? Promise.resolve({ id: clientId, source, paymentId: paymentId.toUpperCase() }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.practitioner.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: studioId } });
  mocks.load.mockResolvedValue({ ok: true, payment });
  mocks.createClient.mockResolvedValue(createClient("https://billing.test", "synthetic-key", {
    global: { fetch: mocks.fetch },
    auth: { autoRefreshToken: false, persistSession: false },
  }));
  mocks.fetch.mockImplementation(async (input: URL) => {
    const url = new URL(input);
    switch (url.pathname.split("/").at(-1)) {
      case "clients":
        expect(url.searchParams.get("studio_id")).toBe(`eq.${studioId}`);
        expect(url.searchParams.get("id")).toBe(`eq.${clientId}`);
        return Response.json([{ id: clientId, name: "Dana Reed", preferred_name: "Dani" }]);
      case "studios":
        expect(url.searchParams.get("id")).toBe(`eq.${studioId}`);
        return Response.json([{ name: "Willow Studio", owner_email: "payments@willow.example", timezone: "America/Toronto" }]);
      case "client_legal_identities":
        expect(url.searchParams.get("client_id")).toBe(`eq.${clientId}`);
        return Response.json([{ client_id: clientId, legal_given_name: "Dana", legal_family_name: "Reed" }]);
      default:
        throw new Error("Unexpected receipt identity read");
    }
  });
});

describe("recorded payment PDF download", () => {
  it("rechecks the exact owner-scoped record and renders an attachment with the client wording", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="payment-receipt-2026-03-07.pdf"');
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(mocks.practitioner).toHaveBeenCalledExactlyOnceWith({ pageStudioId: studioId });
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith({ viewer: { role: "owner" }, studioId, clientId, reference });
    const text = await extractPdfText(new Uint8Array(await response.arrayBuffer()));
    for (const value of ["Willow Studio", "Thank you for your payment of $75.00 USD to Willow Studio.", "Payment receipt", "March 7, 2026", "Hi Dani,", "Dana Reed"]) {
      expect(text.replace(/\s+/g, " ")).toContain(value);
    }
    expect(text).not.toMatch(/outside Hone|studio-recorded|UTC/i);
  });

  it.each(["practitioner", "receptionist"])("refuses a %s before checking financial records", async (role) => {
    mocks.practitioner.mockResolvedValue({ practitioner: { role }, studio: { id: studioId } });
    expect((await request()).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("refuses a stale studio before reading payment records", async () => {
    mocks.practitioner.mockRejectedValue(new IdentityRefusalError("studio-switched", "Changed studios"));
    expect((await request()).status).toBe(409);
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it.each([
    { source: "card", id: clientId, paymentId },
    { source, id: "invalid", paymentId },
    { source, id: clientId, paymentId: "invalid" },
  ])("rejects malformed or inapplicable payment identifiers", async (params) => {
    expect((await request(Promise.resolve(params))).status).toBe(404);
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it.each([["not_found", 404], ["not_viewable", 404], ["read_failed", 503]])(
    "keeps %s private and refuses before looking up identity",
    async (reason, status) => {
      mocks.load.mockResolvedValue({ ok: false, reason });
      const response = await request();
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(mocks.createClient).not.toHaveBeenCalled();
    },
  );
});
