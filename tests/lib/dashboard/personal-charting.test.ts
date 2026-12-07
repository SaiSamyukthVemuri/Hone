import { beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic ids only.
const fx = vi.hoisted(() => ({
  eqs: [] as Array<[string, string, unknown]>,
  fail: null as string | null,
  appts: [] as Array<{ id: string; ends_at: string }>,
  sessions: [] as Array<{ id: string; appointment_id: string }>,
  blocks: [] as Array<{ session_id: string; created_at: string }>,
  cols: [] as Array<[string, string]>,
  ins: [] as Array<[string, string, number]>,
  capBlocks: false,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = (c: string) => ((fx.cols.push([table, c]), q));
      q.eq = (c: string, v: unknown) => ((fx.eqs.push([table, c, v]), q));
      let ids: string[] | null = null;
      for (const m of ["gte", "lte", "is"]) q[m] = () => q;
      q.in = (c: string, v: string[]) => ((ids = v, fx.ins.push([table, c, v.length])), q);
      q.then = (resolve: (v: unknown) => unknown) => {
        if (fx.fail === table) return resolve({ data: null, error: { message: "x" } });
        // Each request answers from ITS OWN id list, as PostgREST does.
        const keep = (rows: Array<Record<string, unknown>>, key: string) =>
          ids ? rows.filter((r) => ids!.includes(r[key] as string)) : rows;
        const data =
          table === "appointments"
            ? fx.appts
            : table === "sessions"
              ? keep(fx.sessions, "appointment_id")
              : fx.capBlocks
                ? fx.blocks
                : keep(fx.blocks, "session_id");
        return resolve({ data, error: null });
      };
      return q;
    },
  }),
}));

import { getPersonalChartedWithin24h } from "@/lib/dashboard/personal-charting";

const NOW = "2026-11-01T12:00:00.000Z";
beforeEach(() => {
  fx.eqs = []; fx.cols = []; fx.fail = null; fx.ins = []; fx.capBlocks = false;
  fx.appts = [{ id: "a1", ends_at: "2026-10-30T10:00:00Z" }, { id: "a2", ends_at: "2026-10-30T12:00:00Z" }];
  fx.sessions = [{ id: "s1", appointment_id: "a1" }, { id: "s2", appointment_id: "a2" }];
  fx.blocks = [{ session_id: "s1", created_at: "2026-10-30T20:00:00Z" }, { session_id: "s2", created_at: "2026-11-01T09:00:00Z" }];
});

describe("getPersonalChartedWithin24h", () => {
  it("counts only this practitioner's completed appointments, with the studio definition of 'within 24h'", async () => {
    const out = await getPersonalChartedWithin24h("studio-1", "prac-1", NOW);
    expect(out).toEqual({ completedCount: 2, chartedWithin24hCount: 1 });
    expect(fx.eqs).toContainEqual(["appointments", "practitioner_id", "prac-1"]);
    expect(fx.eqs).toContainEqual(["appointments", "status", "completed"]);
  });

  it("reads ids and timestamps only: no client, service or price column", async () => {
    await getPersonalChartedWithin24h("studio-1", "prac-1", NOW);
    for (const [, cols] of fx.cols) expect(cols).not.toMatch(/client|service|price|name|email|phone/);
  });

  it("no completed appointments is a true 0/0, not an error", async () => {
    fx.appts = [];
    expect(await getPersonalChartedWithin24h("studio-1", "prac-1", NOW)).toEqual({ completedCount: 0, chartedWithin24hCount: 0 });
  });

  it.each(["appointments", "sessions", "session_blocks"])("a failed %s read throws, never 0/0", async (table) => {
    fx.fail = table;
    await expect(getPersonalChartedWithin24h("studio-1", "prac-1", NOW)).rejects.toThrow("Failed to load personal charting");
  });

  // CHUNKED reads (lib/dashboard/in-chunks.ts): a week of ids in one `.in()`
  // could overrun the gateway's ~8 KiB request line.
  it("a long week is read in studio-scoped chunks and counted completely", async () => {
    const n = 210;
    fx.appts = Array.from({ length: n }, (_, i) => ({ id: `a${i}`, ends_at: "2026-10-30T10:00:00Z" }));
    fx.sessions = fx.appts.map((a, i) => ({ id: `s${i}`, appointment_id: a.id }));
    fx.blocks = fx.sessions.map((x) => ({ session_id: x.id, created_at: "2026-10-30T11:00:00Z" }));
    expect(await getPersonalChartedWithin24h("studio-1", "prac-1", NOW)).toEqual({ completedCount: n, chartedWithin24hCount: n });
    for (const table of ["sessions", "session_blocks"]) {
      const calls = fx.ins.filter(([t]) => t === table);
      expect(calls.length, table).toBe(3);
      for (const [, , len] of calls) expect(len).toBeLessThanOrEqual(80);
      expect(fx.eqs.filter(([t, c, v]) => t === table && c === "studio_id" && v === "studio-1").length, table).toBe(3);
    }
  });

  it("a block chunk at the row cap throws, never a smaller count", async () => {
    fx.capBlocks = true;
    fx.blocks = Array.from({ length: 1000 }, () => ({ session_id: "s1", created_at: "2026-10-30T20:00:00Z" }));
    await expect(getPersonalChartedWithin24h("studio-1", "prac-1", NOW)).rejects.toThrow("Failed to load personal charting");
  });
});
