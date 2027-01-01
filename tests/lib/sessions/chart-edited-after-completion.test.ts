import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const calls = vi.hoisted(() => [] as Array<[string, ...unknown[]]>);
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "limit"]) b[m] = (...args: unknown[]) => (calls.push([m, ...args]), b);
    b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: "e1" }], error: null }).then(res);
    return { from: (...args: unknown[]) => (calls.push(["from", ...args]), b) };
  }),
}));

const { chartEditedAfterCompletion } = await import("@/lib/sessions/chart-completion");

describe("the Edited after completion badge", () => {
  it("reads the mark tied to the current completion, not by comparing times", async () => {
    expect(await chartEditedAfterCompletion("s1", "2026-12-18T15:00:00.123456+00:00")).toBe(true);
    expect(calls).toContainEqual(["eq", "completion_at", "2026-12-18T15:00:00.123456+00:00"]);
    expect(calls).toContainEqual(["eq", "kind", "edited_after_completion"]);
    expect(calls.some(([m]) => m === "gte")).toBe(false);
  });
  it("is never shown for an open chart", async () => {
    calls.length = 0;
    expect(await chartEditedAfterCompletion("s1", null)).toBe(false);
    expect(calls).toEqual([]);
  });
});
