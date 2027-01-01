import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ practitioner: vi.fn(), load: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.practitioner }));
vi.mock("@/lib/billing/issued-receipt-documents", () => ({ loadOwnerReceiptDocuments: mocks.load }));

import { GET } from "@/app/(app)/clients/[id]/receipts/recorded/[source]/[paymentId]/download/route";
import { recordedPaymentReceiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { buildIssuedReceiptDocument, parseIssuedReceipt } from "@/lib/billing/issued-receipt";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { issuedRow } from "./helpers/issued-receipt";
import { extractPdfText } from "./helpers/pdf-text";

const studioId = "11111111-1111-4111-8111-111111111111";
const clientId = "22222222-2222-4222-8222-222222222222";
const paymentId = "33333333-aaaa-4333-8333-333333333333";
const source = "visit_external_payment";
const reference = { source, id: paymentId } as const;
const document = buildIssuedReceiptDocument(parseIssuedReceipt(issuedRow({ source, snapshot: { amount_cents: 7500, currency: "usd" } }))!)!;

function request(params: Parameters<typeof GET>[1]["params"] | null = null) {
  return GET(new Request("https://hone.example.test" + recordedPaymentReceiptDownloadHref(clientId, reference, studioId)), {
    params: params ?? Promise.resolve({ id: clientId, source, paymentId: paymentId.toUpperCase() }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.practitioner.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: studioId } });
  mocks.load.mockResolvedValue({ ok: true, documents: [document] });
});

describe("recorded payment PDF download", () => {
  it("rechecks the exact owner-scoped record and renders an attachment of the issued receipt", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="recorded-payment-receipt.pdf"');
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(mocks.practitioner).toHaveBeenCalledExactlyOnceWith({ pageStudioId: studioId });
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith({ viewer: { role: "owner" }, studioId, clientId, references: [{ source, id: paymentId.toUpperCase() }] });
    const text = await extractPdfText(new Uint8Array(await response.arrayBuffer()));
    for (const value of ["Example Studio", "$75.00 USD", "Studio-recorded payment receipt", "000042", "Hi Ave,", "Avery Legal Example"]) {
      expect(text).toContain(value);
    }
  });

  it.each(["practitioner", "receptionist"])("refuses a %s before checking financial records", async (role) => {
    mocks.practitioner.mockResolvedValue({ practitioner: { role }, studio: { id: studioId } });
    expect((await request()).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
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
    "keeps %s private and sends no file",
    async (reason, status) => {
      mocks.load.mockResolvedValue({ ok: false, reason });
      const response = await request();
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-disposition")).toBeNull();
      },
  );
});
