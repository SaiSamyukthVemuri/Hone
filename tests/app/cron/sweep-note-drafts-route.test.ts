import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/sweep-note-drafts/route";

const admin = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin.create }));

const request = (auth?: string) =>
  new Request("https://hone.example/api/cron/sweep-note-drafts", { headers: auth ? { authorization: auth } : {} });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", "synthetic");
  admin.create.mockReturnValue({ rpc: admin.rpc });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("note draft clean-up", () => {
  it("does nothing without the cron secret", async () => {
    for (const auth of [undefined, "Bearer wrong"]) expect((await GET(request(auth))).status).toBe(401);
    expect(admin.create).not.toHaveBeenCalled();
  });

  it("makes the one clean-up call and returns only how many were removed", async () => {
    admin.rpc.mockResolvedValue({ data: 7, error: null });
    const res = await GET(request("Bearer synthetic"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, removed: 7 });
    expect(admin.rpc.mock.calls).toEqual([["sweep_client_note_drafts"]]);
  });

  it("reports a failed run without the database's own words, and the next run tries again", async () => {
    admin.rpc.mockResolvedValueOnce({ data: null, error: { code: "57014", message: "private database text" } }).mockResolvedValueOnce({ data: 2, error: null });
    const failed = await GET(request("Bearer synthetic"));
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("private database text");

    expect(await (await GET(request("Bearer synthetic"))).json()).toEqual({ ok: true, removed: 2 });
  });
});
