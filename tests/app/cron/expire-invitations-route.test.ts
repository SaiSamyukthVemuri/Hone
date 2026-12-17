import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; args: unknown }>,
  result: { data: 0 as unknown, error: null as unknown },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args?: unknown) => {
      h.calls.push({ fn, args });
      return h.result;
    },
  }),
}));
import { GET } from "@/app/api/cron/expire-invitations/route";

const SECRET = "expire-invitations-route-test-secret";
const saved = process.env.CRON_SECRET;
beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  h.calls = [];
  h.result = { data: 0, error: null };
});
afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});
const request = (auth?: string) =>
  new Request("https://hone.example/api/cron/expire-invitations", {
    headers: auth ? { authorization: auth } : {},
  });
const authed = () => GET(request(`Bearer ${SECRET}`));

describe("GET /api/cron/expire-invitations", () => {
  it("refuses without the bearer, or with the wrong one, and calls nothing", async () => {
    for (const auth of [undefined, "Bearer wrong", SECRET, `Basic ${SECRET}`]) {
      expect((await GET(request(auth))).status, String(auth)).toBe(401);
    }
    delete process.env.CRON_SECRET;
    expect((await GET(request("Bearer undefined"))).status).toBe(401);
    expect(h.calls).toEqual([]);
  });

  it("with the bearer: one unscoped sweep, answering its count", async () => {
    h.result = { data: 3, error: null };
    const res = await authed();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, expired: 3, installed: true });
    expect(h.calls).toEqual([{ fn: "expire_pending_invitations", args: undefined }]);
  });

  it.each(["PGRST202", "42883"])("before 0447 (%s, the command is missing) it answers 200 and changes nothing", async (code) => {
    h.result = { data: null, error: { code, message: "missing" } };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await authed();
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('"event":"invitation_expiry_sweep_not_installed"')]);
    warn.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, expired: 0, installed: false });
    expect(h.calls).toHaveLength(1);
  });

  it("any other database failure answers 500, so the scheduler sees it", async () => {
    h.result = { data: null, error: { code: "42501", message: "permission denied" } };
    const res = await authed();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false });
  });
});

describe("the sweep is scheduled", () => {
  it("vercel.json runs it once a day", () => {
    const vercel = JSON.parse(readFileSync(path.resolve(__dirname, "../../../vercel.json"), "utf8")) as {
      crons: { path: string; schedule: string }[];
    };
    const entry = vercel.crons.find((c) => c.path === "/api/cron/expire-invitations");
    expect(entry?.schedule).toMatch(/^\d+ \d+ \* \* \*$/);
  });
});
