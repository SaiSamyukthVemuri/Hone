import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, maxDuration } from "@/app/api/cron/drain-profile-photo-deletions/route";

const never = () => new Promise<never>(() => undefined);
const after = <T,>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

let listed = 0;
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    // Every list answers just inside its own limit with files nobody has tried yet, and no deletion ever answers.
    rpc: () => {
      const rows = Array.from({ length: 100 }, (_, i) => ({ storage_path: `studio/client/${listed}-${i}.webp` }));
      listed += 1;
      return after(2_900, { data: rows, error: null });
    },
    storage: { from: () => ({ remove: never }) },
  }),
}));
vi.mock("@/lib/google-calendar/sync/upstash", async (original) => ({
  ...(await original<typeof import("@/lib/google-calendar/sync/upstash")>()),
  upstashFromEnv: () => {
    const step = () => pipe;
    const pipe = { set: step, get: step, lpush: step, ltrim: step, lrange: step, expire: step, exec: never };
    return { pipeline: () => pipe };
  },
}));

beforeEach(() => {
  listed = 0;
  vi.stubEnv("CRON_SECRET", "synthetic");
  vi.stubEnv("HONE_PROFILE_PHOTO_DELETION_SWEEP_ENABLED", "true");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://records.example");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "synthetic");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("photo deletion job with its run record", () => {
  it("ends at least 15 seconds before the route is stopped, even when every step runs to its limit", async () => {
    let status: number | null = null;
    void GET(new Request("https://hone.example/api/cron/drain-profile-photo-deletions", { headers: { authorization: "Bearer synthetic" } })).then((res) => (status = res.status));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(status).toBeNull();
    await vi.advanceTimersByTimeAsync(maxDuration * 1_000 - 15_000 - 40_000);
    expect(status).toBe(500);
  });
});
