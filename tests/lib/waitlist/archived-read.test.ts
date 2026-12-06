import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ eqs: [] as Array<[string, unknown]>, result: { data: [] as unknown, error: null as unknown } }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (t: string) => {
      h.eqs.push(["from", t]);
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { h.eqs.push([c, v]); return q; },
        order: () => q,
        limit: () => Promise.resolve(h.result),
      };
      return q;
    },
  }),
}));
const { listArchivedEntries } = await import("@/lib/waitlist/entry-search");
beforeEach(() => { h.eqs = []; h.result = { data: [], error: null }; });
describe("the Archived read lists ONLY removed entries, ONLY of this studio", () => {
  it("filters on status 'removed' and on the studio id, from the entries table", async () => {
    await listArchivedEntries("studio-1");
    expect(h.eqs).toContainEqual(["from", "new_client_waitlist_entries"]);
    expect(h.eqs).toContainEqual(["status", "removed"]);
    expect(h.eqs).toContainEqual(["studio_id", "studio-1"]);
    expect(h.eqs.filter(([c]) => c === "status")).toHaveLength(1);
  });
});
