import { createClient as localClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { getSessionWithBlocks } from "@/lib/supabase/queries";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

function fixture(size = 2) {
  const calls: URL[] = [];
  const session = { id: "session", studio_id: "studio", deleted_at: null };
  const blocks = Array.from({ length: size }, (_, i) => ({
    id: String(i),
    session_id: session.id,
    studio_id: session.studio_id,
    deleted_at: null,
    structured_areas: [0, 1].map((k) => ({
      id: `${i}-${k}`, session_block_id: String(i), studio_id: session.studio_id, display_order: k,
    })),
    area_total: [{ count: 2 }],
  }));
  const passes = blocks.map((block, i) => ({
    id: `p${i}`, session_id: session.id, block_id: block.id, deleted_at: null,
  }));
  const removed: Record<string, unknown>[] = [];
  const counts = new Map<string, number | null>();
  const bodies: Record<string, unknown[]> = {
    sessions: [session], session_blocks: blocks, electrolysis_entries: passes, removed,
  };
  const db = localClient("http://fixture.test", "fixture", {
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        calls.push(url);
        const table = url.pathname.split("/").pop()!;
        const key = table === "session_blocks" && url.searchParams.has("id") ? "removed" : table;
        if (table === "session_block_areas") {
          const ids = url.searchParams.get("session_block_id")?.slice(4, -1).split(",") ?? [];
          bodies[table] = blocks.filter(b => ids.includes(b.id)).flatMap(b => b.structured_areas ?? []);
        }
        const countOf = (name: string) => counts.has(name) ? counts.get(name) : bodies[name].length;
        const data = key === "sessions" && url.searchParams.get("select")?.includes("blocks:session_blocks(")
          ? [{
            ...session,
            blocks, block_total: [{ count: countOf("session_blocks") }],
            passes, pass_total: [{ count: countOf("electrolysis_entries") }],
          }]
          : bodies[key];
        const count = countOf(key);
        const headers = new Headers();
        if (count != null) headers.set("content-range", `${data.length ? "0-" + (data.length - 1) : "*"}/${count}`);
        return Response.json(data, { headers });
      },
    },
  });
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);
  return { calls, session, blocks, passes, removed, counts };
}

const read = () => getSessionWithBlocks("session");

it.each([1, 10, 50, 100, 200])("reads %i blocks, passes and ordered areas in one chart snapshot", async (size) => {
  const { calls } = fixture(size);
  const chart = await read();
  expect(chart?.blocks).toHaveLength(size);
  expect(chart?.blocks.every((b) =>
    b.structured_areas.length === 2 && b.electrolysis_entries.length === 1 && !("area_total" in b),
  )).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0].pathname).toBe("/rest/v1/sessions");
  expect(Object.fromEntries(calls[0].searchParams)).toEqual({
    select: "*,blocks:session_blocks(*,structured_areas:session_block_areas(*),area_total:session_block_areas(count)),block_total:session_blocks(count),passes:electrolysis_entries(*),pass_total:electrolysis_entries(count)",
    id: "eq.session",
    deleted_at: "is.null",
    "blocks.deleted_at": "is.null",
    "block_total.deleted_at": "is.null",
    "passes.deleted_at": "is.null",
    "pass_total.deleted_at": "is.null",
    "blocks.order": "sort_order.asc,id.asc",
    "blocks.structured_areas.order": "display_order.asc,created_at.asc,id.asc",
    "passes.order": "created_at.asc,id.asc",
  });
  expect(chart?.session).toEqual({ id: "session", studio_id: "studio", deleted_at: null });
});

it("accepts a confirmed empty visit", async () => {
  fixture(0);
  expect(await read()).toMatchObject({ blocks: [], orphan_entries: [] });
});

it.each(["session_blocks", "electrolysis_entries"])("requires an exact %s count even below the ceiling", async (table) => {
  for (const count of [null, 3]) {
    fixture().counts.set(table, count);
    await expect(read()).rejects.toThrow(/incomplete/i);
  }
});

it.each([
  { area_total: [] },
  { area_total: [null] },
  { area_total: [{ count: 3 }] },
  { area_total: [{ count: 2 }, { count: 2 }] },
  { structured_areas: null },
])("rejects an incomplete area response %j", async (change) => {
  Object.assign(fixture().blocks[0], change);
  await expect(read()).rejects.toThrow(/incomplete/i);
});

type ChartFixture = ReturnType<typeof fixture>;
const inconsistent: [string, (data: ChartFixture) => void][] = [
  ["unexpected session", ({ session }) => { session.id = "other"; }],
  ["duplicate block", ({ blocks }) => {
    blocks[1].id = blocks[0].id;
    for (const area of blocks[1].structured_areas) area.session_block_id = blocks[0].id;
  }],
  ["duplicate pass", ({ passes }) => { passes[1].id = passes[0].id; }],
  ["duplicate area across blocks", ({ blocks }) => { blocks[1].structured_areas[0].id = blocks[0].structured_areas[0].id; }],
  ["block in another visit", ({ blocks }) => { blocks[0].session_id = "other"; }],
  ["block in another studio", ({ blocks }) => { blocks[0].studio_id = "other"; }],
  ["area on another block", ({ blocks }) => { blocks[0].structured_areas[0].session_block_id = "other"; }],
  ["area in another studio", ({ blocks }) => { blocks[0].structured_areas[0].studio_id = "other"; }],
  ["pass in another visit", ({ passes }) => { passes[0].session_id = "other"; }],
  ["removed block in the visible list", ({ blocks }) => { Object.assign(blocks[0], { deleted_at: "2026-01-01" }); }],
  ["removed pass in the visible list", ({ passes }) => { Object.assign(passes[0], { deleted_at: "2026-01-01" }); }],
  ["missing pass association", ({ passes }) => { Object.assign(passes[0], { block_id: undefined }); }],
];

it.each(inconsistent)("rejects a %s even with matching counts", async (_issue, change) => {
  change(fixture());
  await expect(read()).rejects.toThrow(/incomplete/i);
});

function withRemoval() {
  const data = fixture(1);
  data.passes[0].block_id = "absent";
  data.removed.push({ id: "absent", session_id: "session", studio_id: "studio", deleted_at: "2026-01-01" });
  return data;
}

it("verifies a missing block separately within this visit and studio", async () => {
  const { calls } = withRemoval();
  const chart = await read();
  expect(chart?.blocks[0].electrolysis_entries).toEqual([]);
  expect(chart?.orphan_entries).toEqual([]);
  expect(calls).toHaveLength(2);
  expect(Object.fromEntries(calls[1].searchParams)).toMatchObject({
    id: "in.(absent)", studio_id: "eq.studio", session_id: "eq.session", deleted_at: "not.is.null",
  });
});

it.each([{ id: "other" }, { session_id: "other" }, { studio_id: "other" }, { deleted_at: null }])(
  "rejects an unrelated or unconfirmed removal %j",
  async (change) => {
    Object.assign(withRemoval().removed[0], change);
    await expect(read()).rejects.toThrow(/incomplete/i);
  },
);

it("refuses an uncounted or partial removal check", async () => {
  for (const count of [null, 2]) {
    withRemoval().counts.set("removed", count);
    await expect(read()).rejects.toThrow(/incomplete/i);
  }
});

it.each(["session_blocks", "electrolysis_entries", "session_block_areas"])(
  "cannot combine a later %s response with the original area, pass or session",
  async (changeAt) => {
    const calls: string[] = [];
    function state(before: boolean) {
      const area = before ? "Chin" : "Arm";
      const scope = { studio_id: "studio", session_id: "session", deleted_at: null };
      const revision = before ? "v1" : "v2";
      const areas = [{ id: "a1", session_block_id: "b1", studio_id: scope.studio_id, area, display_order: 0 }];
      const blocks = [{ ...scope, id: "b1", primary_area: area, updated_at: revision, structured_areas: areas, area_total: [{ count: 1 }] }];
      const passes = [{ id: "p1", session_id: "session", deleted_at: null, block_id: "b1", area, hairs_treated: before ? 14 : 4 }];
      const session = { id: "session", studio_id: "studio", deleted_at: null, updated_at: revision };
      const snapshot = { ...session, blocks, passes, block_total: [{ count: 1 }], pass_total: [{ count: 1 }] };
      return { session, snapshot, areas, blocks, passes };
    }
    for (const before of [true, false]) {
      const seen = state(before);
      const db = localClient("http://fixture.test", "fixture", {
        global: {
          fetch: async (input) => {
            const url = new URL(String(input));
            const name = url.pathname.split("/").pop()!;
            calls.push(name);
            const version = name === changeAt ? state(!before) : seen;
            const data = name === "sessions" ? [url.searchParams.get("select") === "*" ? version.session : version.snapshot]
              : name === "session_blocks" ? version.blocks
              : name === "electrolysis_entries" ? version.passes
              : name === "session_block_areas" ? version.areas : [];
            return Response.json(data, { headers: { "content-range": "0-0/1" } });
          },
        },
      });
      vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);
      const chart = await read();
      expect(chart?.session).toEqual(seen.session);
      expect(chart?.blocks[0].updated_at).toBe(seen.session.updated_at);
      expect(chart?.blocks[0].primary_area).toBe(seen.areas[0].area);
      expect(chart?.blocks[0].structured_areas).toEqual(seen.areas);
      expect(chart?.blocks[0].electrolysis_entries).toEqual(seen.passes);
    }
    expect(calls).toEqual(["sessions", "sessions"]);
  },
);
