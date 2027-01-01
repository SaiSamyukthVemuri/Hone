import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as Array<[string, ...unknown[]]>);
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      calls.push(["from", table]);
      const builder: unknown = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
          return (...args: unknown[]) => { calls.push([prop, ...args]); return builder; };
        },
      });
      return builder;
    },
  }),
}));

import { getOpenDisinfectantBatches } from "@/lib/record-keeping/queries";

describe("open disinfectant batches for the discard offer", () => {
  it("filters to open batches before the row limit, so newer discarded batches never push an open one out", async () => {
    await getOpenDisinfectantBatches("studio-a");
    expect(calls).toContainEqual(["from", "record_keeping_disinfectants"]);
    expect(calls).toContainEqual(["eq", "studio_id", "studio-a"]);
    expect(calls).toContainEqual(["is", "date_discarded", null]);
  });
});
