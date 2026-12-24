import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let fail: "shortcuts" | "actions" | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "is", "order", "limit", "not"]) b[op] = () => b;
      b.then = (resolve: (v: unknown) => void) =>
        resolve(
          (table === "studio_care_shortcuts" && fail === "shortcuts") || (table === "session_care_actions" && fail === "actions")
            ? { data: null, error: { code: "x" } }
            : { data: [], error: null },
        );
      return b;
    },
  }),
}));
const { getCareProvided } = await import("@/lib/sessions/care-provided");

// Codex P2 on #2404: a failed read must say so; it must never look like a visit with no recorded care.
describe("getCareProvided reports a failed read", () => {
  it("returns 'unavailable' when either read fails", async () => {
    fail = "actions";
    expect(await getCareProvided("st", "s1")).toBe("unavailable");
    fail = "shortcuts";
    expect(await getCareProvided("st", "s1")).toBe("unavailable");
  });
  it("returns the lists when both reads succeed", async () => {
    fail = null;
    expect(await getCareProvided("st", "s1")).toEqual({ shortcuts: [], actions: [] });
  });
});
