import { describe, expect, it } from "vitest";
import { loadCareShortcutRows } from "@/lib/sessions/care-shortcut-rows";

// Codex P2 on #2404: archived history must never push active shortcuts out of the settings list.
type Call = { table: string; ops: Array<[string, unknown[]]> };
function fake(active: unknown[], archived: unknown[], calls: Call[]) {
  return {
    from(table: string) {
      const call: Call = { table, ops: [] };
      calls.push(call);
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "is", "not", "order", "limit"]) b[op] = (...a: unknown[]) => (call.ops.push([op, a]), b);
      b.then = (resolve: (v: unknown) => void) => {
        const isArchived = call.ops.some(([op]) => op === "not");
        resolve({ data: isArchived ? archived : active, error: null });
      };
      return b;
    },
  } as never;
}
const row = (i: number, archived: boolean) => ({ id: `r${i}`, label: `L${i}`, archived_at: archived ? "2026-12-01T00:00:00Z" : null, updated_at: "2026-12-18T00:00:00Z" });

describe("care shortcut settings rows", () => {
  it("reads the active list on its own, whatever the archive holds", async () => {
    const calls: Call[] = [];
    const out = await loadCareShortcutRows(fake([row(1, false)], Array.from({ length: 200 }, (_, i) => row(100 + i, true)), calls), "st");
    expect(out && out.rows.filter((r) => !r.archived).map((r) => r.id)).toEqual(["r1"]);
    const activeCall = calls.find((c) => c.ops.some(([op, a]) => op === "is" && a[0] === "archived_at"));
    expect(activeCall, "an active-only query").toBeDefined();
    expect(activeCall!.ops.some(([op]) => op === "limit")).toBe(false);
    expect(out!.archivedTruncated).toBe(true);
  });
  it("returns null when a read fails", async () => {
    const failing = { from: () => { const b: Record<string, unknown> = {}; for (const op of ["select", "eq", "is", "not", "order", "limit"]) b[op] = () => b; b.then = (r: (v: unknown) => void) => r({ data: null, error: { code: "x" } }); return b; } } as never;
    expect(await loadCareShortcutRows(failing, "st")).toBeNull();
  });
});
