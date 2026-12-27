import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ checked: {} as Record<string, unknown>, fees: {} as object | null }));
const who = { practitioner: { id: "p1", role: "owner" }, studio: { id: "studio-a", timezone: "America/Toronto", name: "Test" } };
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", async (original) => ({ ...(await original<object>()), getCurrentPractitionerWithStudio: async () => who }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }) }));
vi.mock("@/lib/practice-finance/repository", async (original) => ({ ...(await original<object>()), readRecurring: async () => [], readExpenses: async () => [], readCategories: async () => [], readIncome: async () => [], readRevenueBook: async () => ({}) }));
vi.mock("@/lib/practice-finance/stripe-records", () => ({ booksStripeFeesOn: () => true, loadStripeFees: async () => ({ book: {}, payments: [] }), checkStripeForStudio: async () => h.checked }));
vi.mock("@/lib/billing/platform-fee-settlement", () => ({ checkPlatformFees: async () => undefined }));
vi.mock("@/lib/practice-finance/profit-and-loss", async (original) => ({ ...(await original<object>()), buildProfitAndLoss: () => ({ ok: true, total: { paymentFees: h.fees } }) }));
const past = vi.hoisted(() => vi.fn(async () => ({ access: "refused" })));
vi.mock("@/lib/finance/quickbooks-read", async (original) => ({ ...(await original<object>()), loadQuickbooksExport: past }));
const { GET } = await import("@/app/(app)/financials/books/export.zip/route");
const ask = () => GET(new NextRequest("http://localhost/financials/books/export.zip?from=2026-12-01&to=2026-12-31"));
beforeEach(() => { past.mockClear(); h.fees = {}; h.checked = { ok: false, complete: false, changed: 0, failure: "stripe_unavailable" }; });
afterEach(() => vi.clearAllMocks());

it("makes no file when Stripe's balance could not be read after Hone settled its fee", async () => {
  const answer = await ask();
  expect(answer.status).toBe(503);
  expect(await answer.json()).toMatchObject({ problems: ["Stripe couldn't be read just now. Nothing was exported. Try again later. If it stays, contact Hone."] });
  expect(past).not.toHaveBeenCalled();
});

it("goes on when the read worked, or when the period is before the first month", async () => {
  h.fees = null;
  await ask();
  h.fees = {}; h.checked = { ok: true, complete: true, changed: 0, failure: null };
  await ask();
  expect(past).toHaveBeenCalledTimes(2);
});
