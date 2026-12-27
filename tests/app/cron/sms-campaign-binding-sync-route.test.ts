import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ open: [] as string[], sweeps: [] as unknown[], adminBuilt: 0, failed: 0, costs: { ok: true, read: 1, failed: 0 }, costReads: 0, numbers: { ok: true, without_plan: 0, unread: 0 }, numberChecks: 0 }));
vi.mock("@/lib/sms/number-without-plan-alert", () => ({ alertNumbersWithoutPlan: async () => ((h.numberChecks += 1), h.numbers) }));
vi.mock("@/lib/sms/texting-costs", () => ({ readTextingCosts: async () => ((h.costReads += 1), h.costs) }));
vi.mock("@/lib/sms/provider", () => ({
  campaignStatusReaderFor: (account: string) => ({ name: account }),
}));
vi.mock("@/lib/sms/twilio-account", () => ({
  legacyCredentials: () => (h.open.includes("legacy") ? {} : null),
  honeParentCredentials: () => (h.open.includes("hone") ? {} : null),
  alertIfSameAccount: async () => undefined,
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    h.adminBuilt += 1;
    return { admin: true };
  },
}));
vi.mock("@/lib/sms/campaign-binding-sync", () => ({
  syncCampaignBindings: async (args: unknown) => {
    h.sweeps.push(args);
    return { checked: 2, recorded: 2 - h.failed, refused: 0, skipped: 0, failed: h.failed, read_failed: false };
  },
}));
const { GET } = await import("@/app/api/cron/sms-campaign-binding-sync/route");
const SECRET = "campaign-sync-route-test-secret";
const saved = process.env.CRON_SECRET;
const req = (auth?: string) => new Request("http://localhost/api/cron/sms-campaign-binding-sync", { headers: auth ? { authorization: auth } : {} });
beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  h.open = [];
  h.sweeps = [];
  h.adminBuilt = 0;
  h.failed = 0;
  h.costs = { ok: true, read: 1, failed: 0 };
  h.costReads = 0;
  h.numbers = { ok: true, without_plan: 0, unread: 0 };
  h.numberChecks = 0;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});
describe("sms-campaign-binding-sync cron", () => {
  it("refuses without the cron bearer, before building a client", async () => {
    h.open = ["hone"];
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer wrong"))).status).toBe(401);
    expect(h.adminBuilt).toBe(0);
    expect(h.sweeps).toEqual([]);
  });
  it("not armed: checks nothing, writes nothing, builds no client", async () => {
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: "live_provisioning_not_armed" });
    expect(h.adminBuilt).toBe(0);
    expect(h.sweeps).toEqual([]);
  });
  it.each(["legacy", "hone"])("%s account set: sweeps with the LIVE provider and answers with counts", async (account) => {
    h.open = [account];
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checked: 2, recorded: 2, refused: 0, skipped: 0, failed: 0, read_failed: false, ...(account === "hone" ? { costs: h.costs, numbers: h.numbers } : {}) });
    expect(h.costReads).toBe(account === "hone" ? 1 : 0);
    expect(h.numberChecks).toBe(account === "hone" ? 1 : 0);
    expect(h.sweeps).toEqual([{ admin: { admin: true }, readerFor: expect.any(Function) }]);
  });
  it("a list of costs that cannot be read shows as a failed run", async () => {
    h.open = ["hone"];
    h.costs = { ok: false, read: 0, failed: 0 };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
  });
  it("numbers whose plan cannot be read show as a failed run, also when the costs could not be read", async () => {
    h.open = ["hone"];
    h.costs = { ok: false, read: 0, failed: 0 };
    h.numbers = { ok: false, without_plan: 0, unread: 1 };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
    expect(h.numberChecks).toBe(1);
  });
  it("a failed check makes the run non-200 so it shows as failed", async () => {
    h.open = ["hone"];
    h.failed = 1;
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
  });
});
