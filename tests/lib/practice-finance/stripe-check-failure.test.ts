import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const s = vi.hoisted(() => ({ throws: true, saved: [] as unknown[] }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/stripe/e2e-fake-guard", () => ({ isE2eFakeStripeEnabled: () => false }));
vi.mock("@/lib/stripe/studio-platform", () => ({ readAccountBinding: async () => ({ bound: true, accountId: "acct_1" }), requireStripeForStudio: async () => { throw new Error("no key"); } }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc: async (_name: string, p: { p_failure: string | null }) => { s.saved.push(p.p_failure); return { data: [{ out_result: "ok", out_changed: 0 }], error: null }; },
  from: (table: string) => {
    if (table === "payment_charge_attempts" && s.throws) throw new Error("unexpected");
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "order"]) q[m] = () => q;
    q.range = async () => ({ data: [], error: null });
    q.maybeSingle = async () => ({ data: table === "practice_finance_settings" ? { stripe_fees_from: "2026-11-01" } : null, error: null });
    return q;
  },
}) }));
const { checkStripeForStudio } = await import("@/lib/practice-finance/stripe-records");
beforeEach(() => { vi.stubEnv("HONE_BOOKS_STRIPE_FEES", "on"); s.saved = []; });
afterEach(() => vi.unstubAllEnvs());

it.each([["an unexpected error", true, "read_failed"], ["no usable Stripe connection", false, "stripe_unavailable"]])("%s is stored as a failed read, so Books says so", async (_n, throws, failure) => {
  s.throws = throws;
  expect(await checkStripeForStudio({ id: "studio-a", timezone: "America/Toronto" })).toMatchObject({ ok: false, failure });
  expect(s.saved).toEqual(["stripe_unavailable"]);
});
