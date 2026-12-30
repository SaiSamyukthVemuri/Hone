import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { saveIncomeAction } from "@/app/(app)/financials/books/actions";

const { client, identity, revalidate } = vi.hoisted(() => ({ client: vi.fn(), identity: vi.fn(), revalidate: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: identity }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }),
}));

const original = {
  id: "12000000-0000-4000-8000-000000000001", receivedOn: "2025-02-01", categoryKey: "retail",
  currency: "CAD", amountCents: 12345, taxCents: 0, description: null, importBatchId: null, voidedAt: null,
};
const correction = { original, requestId: "12000000-0000-4000-8000-000000000002" };
const form = { receivedOn: "2025-02-03", categoryKey: "retail", amount: "150", tax: "10", description: "  Test  sale " };
const replacement = { id: "12000000-0000-4000-8000-000000000003", import_batch_id: null };
const write = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "studio", timezone: "UTC" } });
  write.mockImplementation(() => Response.json(replacement));
  client.mockResolvedValue(createClient("https://synthetic.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (init?.method === "POST") return write(pathname, JSON.parse(String(init.body)));
      if (pathname.endsWith("/studios")) return Response.json([{ created_at: "2025-01-01T00:00:00Z" }]);
      return Response.json([], { headers: { "content-range": "*/0" } });
    } },
  }));
});

it("sends the exact prior and validated replacement in a single correction request", async () => {
  const result = await saveIncomeAction({ form, correction }, "studio");
  const expected = {
    received_on: original.receivedOn, category_key: "retail", amount_cents: 12345, tax_cents: 0,
    currency: "CAD", original_currency: null, original_amount_cents: null, description: null,
  };
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith("/rest/v1/rpc/correct_practice_income", {
    p_studio_id: "studio", p_income_id: original.id, p_request_id: correction.requestId, p_expected: expected,
    p_replacement: { ...expected, received_on: form.receivedOn, amount_cents: 15000, tax_cents: 1000, description: "Test sale" },
  });
  expect(result).toMatchObject({ ok: true, income: { id: replacement.id, amountCents: 15000, voidedAt: null } });
  expect(revalidate).toHaveBeenCalledWith("/financials/books");
});

it("rejects staff, absent or changed page studio, prior currency mismatch, invalid amounts and overlapping treatment income", async () => {
  identity.mockResolvedValueOnce({ practitioner: { role: "staff" }, studio: { id: "studio" } });
  expect((await saveIncomeAction({ form, correction }, "studio")).ok).toBe(false);
  expect((await saveIncomeAction({ form, correction })).ok).toBe(false);
  expect((await saveIncomeAction({ form, correction }, "other")).ok).toBe(false);
  expect(client).not.toHaveBeenCalled();
  expect((await saveIncomeAction({ form, correction: { ...correction, original: { ...original, currency: "USD" } } }, "studio")).ok).toBe(false);
  for (const patch of [{ tax: "155" }, { amount: "0" }, { categoryKey: "electrolysis" }, { categoryKey: "unknown" }]) {
    expect(await saveIncomeAction({ form: { ...form, ...patch }, correction }, "studio")).toMatchObject({ ok: false, errors: expect.any(Object) });
  }
  expect(write).not.toHaveBeenCalled();
});

it("reports stale and uncertain outcomes without falling back to an insert or exposing database details", async () => {
  write.mockReturnValueOnce(Response.json({ code: "40001", message: "database details" }, { status: 409 }));
  const result = await saveIncomeAction({ form, correction }, "studio");
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("Reload Books") });
  expect(JSON.stringify(result)).not.toContain("database details");
  write.mockReturnValueOnce(Response.json({ ...replacement, import_batch_id: "unexpected" }));
  expect((await saveIncomeAction({ form, correction }, "studio")).ok).toBe(false);
  expect(write).toHaveBeenCalledTimes(2);
  expect(revalidate).not.toHaveBeenCalled();
});
