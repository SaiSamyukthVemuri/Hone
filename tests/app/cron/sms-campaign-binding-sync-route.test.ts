import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-93 slice 3: /api/cron/sms-campaign-binding-sync. CRON_SECRET only. It reaches the provider ONLY when live provisioning is armed
// (HONE_SMS_PROVISIONING_LIVE + credentials): the fake provider would report "no campaign" and overwrite a real binding with 'none', so
// an unarmed deployment checks nothing and writes nothing. Counts only in the answer.

const h = vi.hoisted(() => ({ armed: false, sweeps: [] as unknown[], adminBuilt: 0, failed: 0 }));

vi.mock("@/lib/sms/provider", () => ({
  liveProvisioningArmed: () => h.armed,
  twilioCampaignStatusReader: { name: "twilio" },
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
  h.armed = false;
  h.sweeps = [];
  h.adminBuilt = 0;
  h.failed = 0;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});

describe("sms-campaign-binding-sync cron", () => {
  it("refuses without the cron bearer, before building a client", async () => {
    h.armed = true;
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

  it("armed: sweeps with the LIVE provider and answers with counts", async () => {
    h.armed = true;
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checked: 2, recorded: 2, refused: 0, skipped: 0, failed: 0, read_failed: false });
    expect(h.sweeps).toEqual([{ admin: { admin: true }, provider: { name: "twilio" } }]);
  });

  it("a failed check makes the run non-200 so it shows as failed", async () => {
    h.armed = true;
    h.failed = 1;
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
  });
});
