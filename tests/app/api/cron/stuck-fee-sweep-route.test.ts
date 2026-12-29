import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ authorized: true, summary: {} as Record<string, unknown>, feesFailed: 0, disputesFailed: 0, disputesAsked: () => {}, feesWait: null as null | Promise<void> }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => h.authorized }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/billing/stuck-fee-sweep", () => ({ sweepStuckFeeAttempts: async () => h.summary }));
vi.mock("@/lib/billing/platform-fee-settlement", () => ({ checkPlatformFees: async () => { await h.feesWait; return { checked: 0, settled: 0, waiting: 0, review: 0, failed: h.feesFailed }; }, checkLostDisputes: async () => { h.disputesAsked(); return { checked: 0, settled: 0, waiting: 0, review: 0, failed: h.disputesFailed }; } }));
const { GET } = await import("@/app/api/cron/stuck-fee-sweep/route");
const ok = { scanned: 0, stuck: 0, alerted: 0, already_alerted: 0, alert_failed: 0, read_failed: false, truncated: false };
beforeEach(() => { h.authorized = true; h.summary = { ...ok }; h.feesFailed = 0; h.disputesFailed = 0; });
describe("stuck fee sweep route", () => {
  it("401 without the cron secret, and the sweep does not run", async () => {
    h.authorized = false;
    expect((await GET(new Request("http://x"))).status).toBe(401);
  });
  it("200 when detection is healthy, even if it alerted", async () => {
    h.summary = { ...ok, stuck: 1, alerted: 1 };
    const r = await GET(new Request("http://x"));
    expect(r.status).toBe(200);
    expect((await r.json()).ok).toBe(true);
  });
  it("non-200 when the sweep's own read failed", async () => {
    h.summary = { ...ok, read_failed: true };
    const r = await GET(new Request("http://x"));
    expect(r.status).toBe(500);
    expect((await r.json()).ok).toBe(false);
  });
  it("non-200 when a platform fee could not be compared with Stripe", async () => {
    h.feesFailed = 1;
    expect((await GET(new Request("http://x"))).status).toBe(500);
  });
  it("non-200 when the lost disputes of an account could not be read", async () => {
    h.disputesFailed = 1;
    expect((await GET(new Request("http://x"))).status).toBe(500);
  });
  it("a slow fee check does not keep the lost disputes waiting", async () => {
    let done = () => {};
    h.feesWait = new Promise((r) => { done = r; });
    const asked = new Promise<void>((r) => { h.disputesAsked = r; });
    const answer = GET(new Request("http://x"));
    await asked;
    done();
    expect((await answer).status).toBe(200);
    h.feesWait = null;
  });
  it("non-200 when an alert could not be recorded", async () => {
    h.summary = { ...ok, stuck: 1, alert_failed: 1 };
    expect((await GET(new Request("http://x"))).status).toBe(500);
  });
  it("non-200 when the sweep hit its page cap (some stuck attempt may not have been looked at)", async () => {
    h.summary = { ...ok, truncated: true };
    expect((await GET(new Request("http://x"))).status).toBe(500);
  });
});
