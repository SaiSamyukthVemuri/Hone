import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  it("review P1 (deploy before apply): before 0429 is applied the run is skipped with 200, and logged", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    h.answer = { data: null, error: { code: "PGRST202", message: "Could not find the function public.purge_expired_studio_sms_test_verifications without parameters in the schema cache", hint: null } };
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: "not_applied" });
    expect(log.mock.calls.map((c) => JSON.parse(String(c[0])).event)).toContain("sms_test_verification_purge_not_applied");
    log.mockRestore();
  });
  it("a missing-object error that names another function still fails (only this command may read as not applied)", async () => {
    h.answer = { data: null, error: { code: "PGRST202", message: "Could not find the function public.some_other_command without parameters in the schema cache", hint: null } };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
  });
  it("a failed or unrecognised answer is non-200 so the run shows as failed", async () => {
    h.answer = { data: null, error: { code: "42501" } };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
    h.answer = { data: "x", error: null };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(500);
  });
});
