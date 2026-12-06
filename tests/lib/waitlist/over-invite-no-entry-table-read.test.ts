import { describe, expect, it, vi } from "vitest";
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
  it("its pre-send check asks the database nothing", async () => {
    const deps = liveWorkerDeps(async () => {});
    const r = await deps.mayStillSend({ itemId: "i", studioId: "s", entryId: "e", batchId: "b", actorUserId: "a" } as never);
    expect(r).toBe("sendable");
    expect(touched).toEqual([]);
  });
});
