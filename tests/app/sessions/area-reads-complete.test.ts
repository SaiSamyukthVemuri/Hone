import { beforeEach, describe, expect, it, vi } from "vitest";

// Treatment areas are saved as a whole set, so a chart or a copy opens only with
// all of its areas.
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ rows: {} as Record<string, Array<Record<string, unknown>>>, failing: new Set<string>() }));
const API_ROWS = 1000;

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: vi.fn(async () => undefined), SessionLineageError: class extends Error {} }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    rpc: async () => ({ data: { eligible: true, source_session_id: "src", source_fingerprint: "fp", source_started_at: "2026-11-01T00:00:00Z" }, error: null }),
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const answer = () => h.failing.has(table)
        ? { data: null, error: { code: "57014" } }
        : { data: (h.rows[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, API_ROWS), error: null };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "order", "limit"]) q[m] = () => q;
      q.in = (column: string, values: unknown[]) => { filters.push((r) => values.includes(r[column])); return q; };
      q.maybeSingle = async () => ({ data: h.rows[table]?.[0] ?? null, error: null });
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
  Array.from({ length: count }, (_, i) => ({ session_block_id: id, area: `Area ${i + 1}`, laterality: "left", display_order: i }));
const copy = () => getWholeSessionCopySourceAction({ clientId: "c1", sessionId: "s1" });

function visit(blocks: number, perBlock: number) {
  const ids = Array.from({ length: blocks }, (_, i) => `b${i + 1}`);
  h.rows = { sessions: [{ id: "s1" }], session_blocks: ids.map(block), session_block_areas: ids.flatMap((id) => areas(id, perBlock)), electrolysis_entries: [] };
}

beforeEach(() => {
  h.failing = new Set();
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
