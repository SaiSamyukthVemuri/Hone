import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ feeCheckFails: false, role: "owner", calls: [] as unknown[][], checked: { ok: true, complete: true, changed: 0, failure: null } as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: h.role }, studio: { id: "studio-a", timezone: "America/Toronto", name: "Test" } }) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }) }));
vi.mock("@/lib/practice-finance/stripe-records", async () => {
  const { NO_STRIPE_FEES } = await import("@/lib/practice-finance/stripe-fees");
  return {
    booksStripeFeesOn: () => process.env.HONE_BOOKS_STRIPE_FEES === "on",
    checkStripeForStudio: async (studio: { id: string }) => { h.calls.push(["stripe", studio.id]); return h.checked; },
    loadStripeFees: async (_db: unknown, studio: { id: string }) => { h.calls.push(["load", studio.id]); return { book: NO_STRIPE_FEES, payments: [] }; },
  };
});
vi.mock("@/lib/billing/platform-fee-settlement", () => ({ checkPlatformFees: async (_now: Date, only: { studioId: string }) => { h.calls.push(["fee", only.studioId]); if (h.feeCheckFails) throw new Error("api_error"); } }));
vi.mock("@/lib/practice-finance/repository", async (original) => ({ ...(await original<typeof import("@/lib/practice-finance/repository")>()), readTaxPeriods: async () => [] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: unknown) => { h.calls.push([name, args]); return { data: null, error: null }; },
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["update", "eq", "in", "is"]) q[m] = (...args: unknown[]) => { h.calls.push([`${table}.${m}`, ...args]); return q; };
      q.select = async () => ({ data: [], error: null });
      return q;
    },
  }),
}));
const { setStripeFeesFromAction, checkStripeFeesAction, answerFeeOverlapAction } = await import("@/app/(app)/financials/books/actions");
const EXPENSE = "11111111-1111-4111-8111-111111111111";
const all = () => [setStripeFeesFromAction("2026-12-01"), checkStripeFeesAction(), answerFeeOverlapAction([EXPENSE], "same")];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T15:00:00Z") });
  vi.stubEnv("HONE_BOOKS_STRIPE_FEES", "on");
  h.role = "owner"; h.feeCheckFails = false; h.calls = []; h.checked = { ok: true, complete: true, changed: 0, failure: null };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("the owner's actions for Stripe's fees", () => {
  it.each(["staff", "admin"])("refuses a %s before anything is read or written", async (role) => {
    h.role = role;
    for (const r of await Promise.all(all())) expect(r.ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("does nothing while the switch is off", async () => {
    vi.stubEnv("HONE_BOOKS_STRIPE_FEES", "");
    for (const r of await Promise.all(all())) expect(r).toEqual({ ok: false, message: "Stripe's own fees aren't switched on yet." });
    expect(h.calls).toEqual([]);
  });

  it("saves the first month for the signed-in owner's studio, then reads that studio's Stripe", async () => {
    expect((await setStripeFeesFromAction("2026-12-01")).ok).toBe(true);
    expect(h.calls).toEqual([["set_practice_stripe_fees_from", { p_studio_id: "studio-a", p_from: "2026-12-01", p_currency: "CAD" }], ["fee", "studio-a"], ["stripe", "studio-a"], ["load", "studio-a"]]);
  });

  it("stops without asking Stripe", async () => {
    await setStripeFeesFromAction(null);
    expect(h.calls.map(([name]) => name)).toEqual(["set_practice_stripe_fees_from", "load"]);
  });

  it.each(["2027-01-01", "2026-12-02", "2026-11-05", "2026-02-30", "2010-12-01", "", "tomorrow"])("refuses %j as a first month", async (from) => {
    expect(await setStripeFeesFromAction(from)).toEqual({ ok: false, message: "Choose a month up to this one." });
    expect(h.calls).toEqual([]);
  });

  it.each([false, true])("Check Stripe now also asks about Hone's own fee, for that studio only (that check fails: %s)", async (fails) => {
    h.feeCheckFails = fails;
    expect((await checkStripeFeesAction()).ok).toBe(true);
    expect(h.calls).toEqual([["fee", "studio-a"], ["stripe", "studio-a"], ["load", "studio-a"]]);
  });

  it("says so when Stripe couldn't be read, and keeps what was read before", async () => {
    h.checked = { ok: false, complete: false, changed: 0, failure: "stripe_unavailable" };
    expect(await checkStripeFeesAction()).toMatchObject({ ok: true, message: "Stripe couldn't be read just now. Books shows what it read before. Try again later." });
    expect(await setStripeFeesFromAction("2026-12-01")).toMatchObject({ ok: true, message: "The month is saved. Stripe couldn't be read just now. Books shows what it read before. Try again later." });
  });

  it("stores an answer only on the owner's own studio's costs, and refuses anything else", async () => {
    await answerFeeOverlapAction([EXPENSE], "separate");
    expect(h.calls).toEqual([["practice_expenses.update", { stripe_fee_overlap: "separate" }], ["practice_expenses.eq", "studio_id", "studio-a"], ["practice_expenses.in", "id", [EXPENSE]], ["practice_expenses.is", "voided_at", null]]);
    h.calls = [];
    for (const [ids, answer] of [[[], "same"], [["x"], "same"], [[EXPENSE], "maybe"]] as const) expect((await answerFeeOverlapAction(ids as never, answer as never)).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });
});
