import { deploymentSchedules } from "@/tests/helpers/kappa-targets";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/drain-profile-photo-deletions/route";

const admin = vi.hoisted(() => ({
  create: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin.create }));

const SECRET = "synthetic-cron-secret";
const FEATURE = "HONE_PORTAL_ID_PHOTO_ENABLED";
const WORKER = "HONE_PROFILE_PHOTO_DELETION_SWEEP_ENABLED";
const PENDING = "pending_client_id_photo_object_deletions";
const ACK = "ack_client_id_photo_object_deletion";
const EARLY = "11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222/33333333-3333-3333-3333-333333333333.webp";
const LATER = "11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222/44444444-4444-4444-4444-444444444444.webp";

function request(auth?: string) {
  return new Request("https://hone.example/api/cron/drain-profile-photo-deletions", {
    headers: auth ? { authorization: auth } : {},
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv(FEATURE, "false");
  vi.stubEnv(WORKER, "true");
  admin.create.mockReturnValue({ rpc: admin.rpc, storage: { from: admin.from } });
  admin.from.mockReturnValue({ remove: admin.remove });
  admin.remove.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("independent identification-photo deletion sweep", () => {
  it("refuses an unauthenticated request before creating an admin client", async () => {
    for (const auth of [undefined, "Bearer wrong", `Basic ${SECRET}`]) {
      expect((await GET(request(auth))).status).toBe(401);
    }
    vi.stubEnv("CRON_SECRET", undefined);
    expect((await GET(request(`Bearer ${SECRET}`))).status).toBe(401);
    expect(admin.create).not.toHaveBeenCalled();
  });

  it("keeps database and storage dormant before the separate maintenance approval", async () => {
    vi.stubEnv(FEATURE, "true");
    for (const value of [undefined, "false", "TRUE"]) {
      vi.stubEnv(WORKER, value);
      const res = await GET(request(`Bearer ${SECRET}`));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, skipped: true });
    }
    expect(admin.create).not.toHaveBeenCalled();
  });

  it("processes due jobs twice without any successful user edit, including when the photo feature is off", async () => {
    admin.rpc
      .mockResolvedValueOnce({ data: [{ storage_path: EARLY }, { storage_path: LATER }], error: null })
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: [{ storage_path: EARLY }], error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    admin.remove.mockResolvedValueOnce({ error: { message: EARLY } });
    const result = await GET(request(`Bearer ${SECRET}`));
    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ ok: false, deleted: 1, failed: 1 });
    expect(admin.rpc.mock.calls).toEqual([[PENDING, { p_limit: 10 }], [ACK, { p_storage_path: LATER }]]);

    const retry = await GET(request(`Bearer ${SECRET}`));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true, deleted: 1, failed: 0 });
    expect(admin.rpc.mock.calls.slice(2)).toEqual([[PENDING, { p_limit: 10 }], [ACK, { p_storage_path: EARLY }]]);
    expect(admin.from.mock.calls).toEqual(Array(3).fill(["client-identification-photos"]));
    expect(admin.remove.mock.calls).toEqual([[[EARLY]], [[LATER]], [[EARLY]]]);
  });

  it("fails a pass without revealing path or database diagnostics if the queue listing fails", async () => {
    admin.rpc.mockResolvedValue({ data: null, error: { message: EARLY } });
    const res = await GET(request(`Bearer ${SECRET}`));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false });
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("leaves a failed acknowledgement for retry and never counts a refused acknowledgement as deleted", async () => {
    admin.rpc
      .mockResolvedValueOnce({ data: [{ storage_path: EARLY }, { storage_path: LATER }], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: EARLY } })
      .mockResolvedValueOnce({ data: false, error: null });
    const res = await GET(request(`Bearer ${SECRET}`));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, deleted: 0, failed: 2 });
    expect(admin.rpc.mock.calls.slice(1)).toEqual([[ACK, { p_storage_path: EARLY }], [ACK, { p_storage_path: LATER }]]);
  });

  it("is registered on the existing daily cron schedule", () => {
    const vercel = deploymentSchedules(readFileSync("vercel.json", "utf8")).production as { crons: { path: string; schedule: string }[] };
    expect(vercel.crons.filter(({ path }) => path === "/api/cron/drain-profile-photo-deletions")).toEqual([
      { path: "/api/cron/drain-profile-photo-deletions", schedule: "0 5 * * *" },
    ]);
  });
});
