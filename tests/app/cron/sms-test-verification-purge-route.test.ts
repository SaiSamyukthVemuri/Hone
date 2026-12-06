import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-93 / 0429 (privacy addendum G): expired test-number verifications are purged on a clock as well as by each start. CRON_SECRET
// only; one service_role command that deletes rows an hour past their start and returns a COUNT. No number, no row content.

const h = vi.hoisted(() => ({ adminBuilt: 0, calls: [] as string[], answer: { data: 3 as unknown, error: null as unknown } }));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    h.adminBuilt += 1;
    return {
      rpc: async (fn: string) => {
        h.calls.push(fn);
        return h.answer;
      },
    };
  },
}));

const { GET } = await import("@/app/api/cron/sms-test-verification-purge/route");

const SECRET = "test-verification-purge-secret";
const saved = process.env.CRON_SECRET;
const req = (auth?: string) => new Request("http://localhost/api/cron/sms-test-verification-purge", { headers: auth ? { authorization: auth } : {} });

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  h.adminBuilt = 0;
  h.calls = [];
  h.answer = { data: 3, error: null };
});
afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});

describe("sms-test-verification-purge cron", () => {
  it("refuses without the cron bearer, before building a client", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer wrong"))).status).toBe(401);
    expect(h.adminBuilt).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("purges through the one command and answers with the count only", async () => {
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, purged: 3 });
    expect(h.calls).toEqual(["purge_expired_studio_sms_test_verifications"]);
  });

  it("a failed or unrecognised answer is non-200 so the run shows as failed", async () => {
    h.answer = { data: null, error: { code: "42501" } };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
    h.answer = { data: "x", error: null };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
  });
});
