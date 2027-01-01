import { beforeEach, describe, expect, it, vi } from "vitest";

// Treatment areas are saved as a whole set, so a chart or a copy opens only with
// all of its areas.
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ rows: {} as Record<string, Array<Record<string, unknown>>>, failing: new Set<string>(), missing: new Set<string>(), totals: {} as Record<string, number> }));
const API_ROWS = 1000;

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: vi.fn(async () => undefined), SessionLineageError: class extends Error {} }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    rpc: async () => ({ data: { eligible: true, source_session_id: "src", source_fingerprint: "fp", source_started_at: "2026-11-01T00:00:00Z" }, error: null }),
    from(table: string) {
      let counting = false;
      let embedded = false;
      const passOrder: string[] = [];
      const filters: Array<(r: Row) => boolean> = [];
      const order: string[] = [];
      const readRows = () => {
        const rows = (h.rows[table] ?? []).filter((r) => filters.every((f) => f(r)));
        if (table === "electrolysis_entries") {
          rows.sort((a, b) => {
            for (const column of order) {
              const d = String(a[column]).localeCompare(String(b[column]));
              if (d) return d;
            }
            return 0;
          });
        }
        return rows;
      };
      const answer = () => h.failing.has(table)
        ? { data: null, error: { code: "57014" } }
        : h.missing.has(table) ? { data: null, error: null }
        : { data: readRows().slice(0, API_ROWS), count: counting ? h.totals[table] ?? readRows().length : null, error: null };
      const q: Record<string, unknown> = {};
      q.limit = () => q;
      q.eq = (column: string, value: unknown) => {
        filters.push(r => !(column in r) || r[column] === value);
        return q;
      };
      q.select = (fields: string, options?: { count: string }) => {
        counting = options?.count === "exact";
        embedded = table === "sessions" && fields.includes("blocks:session_blocks(");
        return q;
      };
      q.order = (column: string, options: { ascending?: boolean; referencedTable?: string }) => {
        if (options.ascending !== false) (options.referencedTable === "passes" ? passOrder : order).push(column);
        return q;
      };
      q.is = (column: string, value: null) => { filters.push(r => (r[column] ?? null) === value); return q; };
      q.not = (column: string, op: string, value: null) => {
        if (op === "is") filters.push(r => (r[column] ?? null) !== value);
        return q;
      };
      q.in = (column: string, values: unknown[]) => { filters.push((r) => values.includes(r[column])); return q; };
      q.maybeSingle = async () => {
        const session = h.rows[table]?.[0];
        if (!session || !embedded) return { data: session ?? null, error: null };
        if (["session_blocks", "session_block_areas", "electrolysis_entries"].some(t => h.failing.has(t))) {
          return { data: null, error: { code: "57014" } };
        }
        const active = (table: string) => h.rows[table].filter(r => r.deleted_at == null && (r.session_id ?? session.id) === session.id);
        const live = active("session_blocks");
        const entries = active("electrolysis_entries").sort((a, b) => {
          for (const column of passOrder) {
            const d = String(a[column]).localeCompare(String(b[column]));
            if (d) return d;
          }
          return 0;
        });
        const blocks = live.slice(0, API_ROWS).map((row) => {
          const linked = h.rows.session_block_areas.filter((area) => area.session_block_id === row.id);
          return {
            studio_id: "st1", session_id: session.id, deleted_at: null, ...row,
            structured_areas: h.missing.has("session_block_areas") ? null : linked.slice(0, API_ROWS),
            area_total: [{ count: h.totals.session_block_areas ?? linked.length }],
          };
        });
        return { data: {
          ...session,
          blocks: h.missing.has("session_blocks") ? null : blocks,
          block_total: [{ count: h.totals.session_blocks ?? live.length }],
          passes: h.missing.has("electrolysis_entries") ? null
            : entries.slice(0, API_ROWS).map(r => ({ session_id: session.id, deleted_at: null, ...r })),
          pass_total: [{ count: h.totals.electrolysis_entries ?? entries.length }],
        }, error: null };
      };
      q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(answer()).then(resolve, reject);
      return q;
    },
  })),
}));
vi.mock("@/lib/supabase/queries", async (original) => ({
  ...(await original<typeof import("@/lib/supabase/queries")>()),
  getCurrentPractitionerWithStudio: vi.fn(async () => ({ practitioner: { id: "p1", active: true }, studio: { id: "st1" } })),
}));

import { getSessionWithBlocks } from "@/lib/supabase/queries";
import { getWholeSessionCopySourceAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions";

const block = (id: string) => ({ id, sort_order: 1, mode: "thermo", primary_area: "Chin", side: "left", machine_profile_id: null });
const areas = (id: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${id}-a${i}`, studio_id: "st1", session_block_id: id, area: `Area ${i + 1}`, laterality: "left", display_order: i,
  }));
const copy = () => getWholeSessionCopySourceAction({ clientId: "c1", sessionId: "s1" });

function visit(blocks: number, perBlock: number) {
  const ids = Array.from({ length: blocks }, (_, i) => `b${i + 1}`);
  h.rows = { sessions: [{ id: "s1", studio_id: "st1", deleted_at: null }], session_blocks: ids.map(block), session_block_areas: ids.flatMap((id) => areas(id, perBlock)), electrolysis_entries: [] };
}

beforeEach(() => {
  h.failing = new Set();
  h.missing = new Set();
  h.totals = {};
  visit(1, 3);
});

describe("copying the last visit", () => {
  it("offers every area of the visit", async () => {
    const result = await copy();
    expect(result.ok && result.source[0]!.areas.map((a) => a.area)).toEqual(["Area 1", "Area 2", "Area 3"]);
  });

  it.each(["session_block_areas", "electrolysis_entries"])("offers nothing when %s cannot be read", async (table) => {
    h.failing.add(table);
    expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
  });

  it("offers nothing when the area read stopped at the row limit", async () => {
    visit(50, 21);
    expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
  });
});

describe("opening a chart for editing", () => {
  it("has every area of every block, also past one answer of the database", async () => {
    visit(101, 10);
    const chart = await getSessionWithBlocks("s1");
    expect(chart!.blocks).toHaveLength(101);
    expect(chart!.blocks.filter((b) => b.structured_areas.length !== 10)).toEqual([]);
  });

  it("refuses to open with a part of the areas", async () => {
    visit(50, 21);
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/may be incomplete/);
  });

  it("refuses to open when the areas cannot be read", async () => {
    h.failing.add("session_block_areas");
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/block areas/);
  });
});

describe("a partial visit is never offered as a complete chart", () => {
  it.each(["session_blocks", "session_block_areas", "electrolysis_entries"])("refuses a missing %s array during copy", async table => {
    h.missing.add(table);
    expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
  });

  it.each(["session_blocks", "session_block_areas", "electrolysis_entries"])("refuses a missing %s array on chart open", async table => {
    h.missing.add(table);
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete|failed to load/i);
  });

  it.each(["session_blocks", "electrolysis_entries"])("never opens a clipped %s list", async table => {
    if (table === "session_blocks") visit(1_001, 0);
    else h.rows.electrolysis_entries = Array.from({ length: 1_001 }, (_, n) => ({ id: String(n), block_id: "b1" }));
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete|failed to load/i);
  });

  it("does not copy a partial list of blocks", async () => {
    visit(1_001, 0);
    expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
  });

  it("accepts exactly 1,000 passes only with a matching count", async () => {
    h.rows.electrolysis_entries = Array.from({ length: 1_000 }, (_, n) => ({ id: String(n), block_id: "b1" }));
    h.totals.electrolysis_entries = 1_000;
    const chart = await getSessionWithBlocks("s1");
    expect(chart?.blocks[0]?.electrolysis_entries).toHaveLength(1_000);
    h.totals.electrolysis_entries = 1_001;
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
  });

  it("refuses a short list when the database confirms a missing block", async () => {
    h.totals.session_blocks = 2;
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
  });

  it.each(["session_blocks", "session_block_areas", "electrolysis_entries"])("declines a copy when %s returns fewer rows than its count", async table => {
    h.totals[table] = h.rows[table].length + 1;
    expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
  });

  it("does not display an incomplete area set below the default ceiling", async () => {
    h.totals.session_block_areas = 4;
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
  });

  it("does not silently hide a pass whose block is missing from this read", async () => {
    h.rows.electrolysis_entries = [{ id: "p1", block_id: "b2" }];
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
  });

  it("preserves an unassigned historical pass and keeps a removed area out of the active chart", async () => {
    h.rows.session_blocks.push({ ...block("b2"), deleted_at: "2026-01-01", studio_id: "st1", session_id: "s1" });
    h.rows.electrolysis_entries = [{ id: "p1", block_id: null }, { id: "p2", block_id: "b2" }];
    const chart = await getSessionWithBlocks("s1");
    expect(chart?.blocks.map(b => b.id)).toEqual(["b1"]);
    expect(chart?.orphan_entries.map(e => e.id)).toEqual(["p1"]);
    expect(chart?.blocks[0]?.electrolysis_entries).toEqual([]);
  });

  it.each([
    { studio_id: "st1", session_id: "other-session" },
    { studio_id: "other-studio", session_id: "s1" },
  ])("a removed block outside this visit cannot account for the missing pass ($studio_id, $session_id)", async scope => {
    h.rows.session_blocks.push({ ...block("b2"), deleted_at: "2026-01-01", ...scope });
    h.rows.electrolysis_entries = [{ id: "p1", block_id: "b2" }];
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
  });

  it("breaks tied pass times by id even when the response order changes", async () => {
    const at = "2026-12-01T10:00:00.000000Z";
    h.rows.electrolysis_entries = ["p2", "p1"].map(id => ({ id, block_id: "b1", created_at: at }));
    for (let i = 0; i < 2; i++) {
      const chart = await getSessionWithBlocks("s1");
      expect(chart?.blocks[0]?.electrolysis_entries.map(e => e.id)).toEqual(["p1", "p2"]);
      h.rows.electrolysis_entries.reverse();
    }
  });

  it("allows genuinely empty area and pass lists", async () => {
    visit(1, 0);
    const chart = await getSessionWithBlocks("s1");
    expect(chart?.blocks[0]?.structured_areas).toEqual([]);
    expect(chart?.blocks[0]?.electrolysis_entries).toEqual([]);
    const offered = await copy();
    expect(offered.ok && offered.source.length).toBe(1);
  });
});

describe("retaining independent chart checks with embedded areas", () => {
  it("keeps the 1,000-area ceiling even when every embedded total matches", async () => {
    visit(50, 20);
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
    expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
  });

  it("checks the ceiling again in the next 50-block group", async () => {
    visit(100, 20);
    h.rows.session_block_areas = h.rows.session_block_areas.filter((a) => a.session_block_id !== "b1");
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
  });

  it("requires a different confirmed removal for every missing block", async () => {
    const removed = { ...block("b2"), deleted_at: "2026-01-01", studio_id: "st1", session_id: "s1" };
    h.rows.session_blocks.push(removed, { ...removed });
    h.rows.electrolysis_entries = [{ id: "p2", block_id: "b2" }, { id: "p3", block_id: "b3" }];
    await expect(getSessionWithBlocks("s1")).rejects.toThrow(/incomplete/i);
  });

  it("accounts for every removed block across multiple verification reads", async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `removed-${i}`);
    h.rows.session_blocks.push(...ids.map((id) => ({
      ...block(id), deleted_at: "2026-01-01", studio_id: "st1", session_id: "s1",
    })));
    h.rows.electrolysis_entries = ids.map((id) => ({ id: `pass-${id}`, block_id: id }));
    const chart = await getSessionWithBlocks("s1");
    expect(chart?.blocks.map((b) => b.id)).toEqual(["b1"]);
    expect(chart?.blocks[0]?.electrolysis_entries).toEqual([]);
    expect(chart?.orphan_entries).toEqual([]);
  });
});
