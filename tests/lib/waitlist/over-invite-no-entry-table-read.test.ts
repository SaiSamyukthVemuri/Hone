import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("server-only", () => ({}));
const touched: string[] = [];
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (t: string) => {
      touched.push(t);
      throw new Error(`service role read of ${t}`);
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));
const { liveWorkerDeps } = await import("@/lib/waitlist/over-invite-run");
describe("the background worker never reads the waitlist entries with the service role", () => {
  it("its confirm-time pre-send check asks the database nothing", async () => {
    const deps = liveWorkerDeps(async () => {}, "scoped");
    const r = await deps.mayStillSend({ itemId: "i", studioId: "s", entryId: "e", batchId: "b", actorUserId: "a" } as never);
    expect(r).toBe("sendable");
    expect(touched).toEqual([]);
  });
  it("its background pre-send check reads the studio's opening, never the waitlist entries, and a failed read is not sendable", async () => {
    touched.length = 0;
    const deps = liveWorkerDeps(async () => {}, "background");
    const r = await deps.mayStillSend({ itemId: "i", studioId: "s", entryId: "e", batchId: "b", actorUserId: "a", serviceId: "v", startDate: "2026-12-01", endDate: "2099-12-31", allowedWeekdays: null, ttlHours: 48 });
    expect(r).toBe("read_failed");
    expect(touched).toEqual(["studios"]);
    expect(touched).not.toContain("new_client_waitlist_entries");
  });
  it("no source of the worker reads that table through the admin client", () => {
    for (const f of ["lib/waitlist/over-invite-deliver.ts", "lib/waitlist/over-invite-run.ts", "lib/waitlist/over-invite-worker.ts", "lib/waitlist/batch-send-check.ts", "lib/waitlist/batch-send-check-live.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/createAdminClient\(\)[\s\S]{0,80}new_client_waitlist_entries/);
    }
    const deliver = readFileSync("lib/waitlist/over-invite-deliver.ts", "utf8");
    expect(deliver).toMatch(/reader\.from\("new_client_waitlist_entries"\)/);
    expect(deliver).not.toMatch(/createAdminClient\(\)\s*\.from\("new_client_waitlist_entries"\)/);
  });
});
