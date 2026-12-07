import { describe, expect, it } from "vitest";
import { readEarlierReadings } from "@/lib/machines/multiplex-earlier-readings-read";
import { MULTIPLEX_CONVERT_RETIRE_REASON } from "@/lib/machines/multiplex-convert";
type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>, failOn: string | null = null) {
  const reads: string[] = [];
  return {
    reads,
    from(table: string) {
      return {
        select(cols: string) {
          reads.push(table);
          const filters: Array<(r: Row) => boolean> = [];
          const orders: string[] = [];
          const q = {
            eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return q; },
            in(c: string, v: string[]) { filters.push((r) => v.includes(String(r[c]))); return q; },
            not(c: string, op: string, v: unknown) { if (op === "is" && v === null) filters.push((r) => r[c] !== null && r[c] !== undefined); return q; },
            order(c: string) { orders.push(c); return q; },
            then(res: (v: unknown) => unknown) {
              if (failOn === table) return res({ data: null, error: { message: "read failed" } });
              const keep = cols.split(",").map((s) => s.trim());
              const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
              const sorted = [...rows].sort((a, b) => { for (const o of orders) { const x = String(a[o] ?? ""), y = String(b[o] ?? ""); if (x !== y) return x < y ? -1 : 1; } return 0; });
              return res({ data: sorted.map((r) => Object.fromEntries(keep.filter((k) => k in r).map((k) => [k, r[k]]))), error: null });
            },
          };
          return q;
        },
      };
    },
  };
}
const R = MULTIPLEX_CONVERT_RETIRE_REASON;
const chart = (): Record<string, Row[]> => ({
  session_blocks: [
    { id: "old-1", studio_id: "st1", session_id: "s1", deleted_at: "t", delete_reason: R, mode: "thermo", energy_level: 10, machine_frequency: "13.56 MHz", custom_area_detail: "left jaw corner" },
    { id: "old-2", studio_id: "st1", session_id: "s1", deleted_at: "t", delete_reason: "Removed by practitioner", mode: "thermo" },
    { id: "old-3", studio_id: "st1", session_id: "s1", deleted_at: null, delete_reason: null, mode: "blend" },
    { id: "old-4", studio_id: "st2", session_id: "s1", deleted_at: "t", delete_reason: R, mode: "galvanic" },
  ],
  session_block_areas: [
    { session_block_id: "old-1", studio_id: "st1", area: "Chin", laterality: "left", display_order: 0 },
  ],
  electrolysis_entries: [
    { id: "p2", block_id: "old-1", session_id: "s1", created_at: "2026-12-06T09:10:00Z", deleted_at: "t", delete_reason: R, galvanic_ma: 0.8, units_of_lye: 30, comments: "second" },
    { id: "p1", block_id: "old-1", session_id: "s1", created_at: "2026-12-06T09:00:00Z", deleted_at: "t", delete_reason: R, thermolysis_intensity_percent: 40, comments: "first" },
    { id: "p0", block_id: "old-1", session_id: "s1", created_at: "2026-12-06T08:50:00Z", deleted_at: "t", delete_reason: "Entered in error", comments: "removed earlier" },
    { id: "q1", block_id: "old-3", session_id: "s1", created_at: "2026-12-06T09:00:00Z", deleted_at: null, delete_reason: null, comments: "live legacy pass" },
  ],
});
const CLAIMS = [
  { oldId: "old-1", newId: "new-1", generation: 0 },
  { oldId: "old-2", newId: "new-2", generation: 0 },
  { oldId: "old-3", newId: "new-3", generation: 0 },
  { oldId: "old-4", newId: "new-4", generation: 0 },
];
describe("readEarlierReadings", () => {
  it("returns the switch-retired earlier area and EVERY pass the switch voided, in chart order, keyed by the MultiPlex area that replaced it", async () => {
    const r = await readEarlierReadings(fakeDb(chart()), "st1", "s1", CLAIMS);
    expect(r.ok).toBe(true);
    expect(Object.keys(r.byNewId)).toEqual(["new-1"]);
    const e = r.byNewId["new-1"]!;
    expect(e.block).toMatchObject({ mode: "thermo", energy_level: 10, machine_frequency: "13.56 MHz", structured_areas: [{ area: "Chin", laterality: "left" }] });
    expect(e.passes.map((p) => p.id), "both voided passes, oldest first; the pass removed before the switch is not one of them").toEqual(["p1", "p2"]);
    expect(e.passes[1]).toMatchObject({ galvanic_ma: 0.8, units_of_lye: 30, comments: "second" });
  });
  it("ignores an earlier area removed some other way, one still live (unfinished switch) and another studio's", async () => {
    const r = await readEarlierReadings(fakeDb(chart()), "st1", "s1", CLAIMS);
    for (const id of ["new-2", "new-3", "new-4"]) expect(r.byNewId[id], id).toBeUndefined();
  });
  it("reads nothing when the visit has no recorded switch", async () => {
    const db = fakeDb(chart());
    expect(await readEarlierReadings(db, "st1", "s1", [])).toEqual({ ok: true, byNewId: {} });
    expect(db.reads).toEqual([]);
  });
  it("a FAILED read of any table says so (ok: false), never an empty history", async () => {
    for (const t of ["session_blocks", "session_block_areas", "electrolysis_entries"]) {
      expect(await readEarlierReadings(fakeDb(chart(), t), "st1", "s1", CLAIMS), t).toEqual({ ok: false, byNewId: {} });
    }
  });
  it("is wired into the session page after the claims read, and handed to the blocks view", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    expect(page).toMatch(/readEarlierReadings\(db, studio\.id, session\.id, claims\.claims\)/);
    expect(page).toMatch(/earlierReadings=\{earlierReadings\}/);
  });
});
