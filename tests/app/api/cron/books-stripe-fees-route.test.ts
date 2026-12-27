import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ authorized: true, calls: 0, summary: {} as Record<string, unknown> }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => h.authorized }));
vi.mock("@/lib/practice-finance/stripe-fee-check", () => ({ checkAllStudios: async () => { h.calls += 1; return h.summary; } }));
const { GET } = await import("@/app/api/cron/books-stripe-fees/route");
const healthy = { studios: 1, checked: 1, unfinished: 0, failed: 0, late_payments: 0, read_failed: false, alert_failed: 0 };
beforeEach(() => { h.authorized = true; h.calls = 0; h.summary = { ...healthy }; vi.stubEnv("HONE_BOOKS_STRIPE_FEES", "on"); });
afterEach(() => vi.unstubAllEnvs());
describe("the daily check of Stripe's fee records", () => {
  it("401 without the cron secret, and nothing runs", async () => {
    h.authorized = false;
    expect((await GET(new Request("http://x"))).status).toBe(401);
    expect(h.calls).toBe(0);
  });
  it.each(["", "off", "true", "1", "ON"])("does nothing while the switch is %j", async (value) => {
    vi.stubEnv("HONE_BOOKS_STRIPE_FEES", value);
    expect(await (await GET(new Request("http://x"))).json()).toEqual({ ok: true, off: true });
    expect(h.calls).toBe(0);
  });
  it("answers 200 when every studio was read, and 500 when one wasn't", async () => {
    expect((await GET(new Request("http://x"))).status).toBe(200);
    for (const bad of [{ failed: 1 }, { read_failed: true }, { alert_failed: 1 }]) {
      h.summary = { ...healthy, ...bad };
      expect((await GET(new Request("http://x"))).status).toBe(500);
    }
  });
});
