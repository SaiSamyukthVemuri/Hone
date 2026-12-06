import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseOrFilter } from "./helpers/postgrest-or";
type Row = Record<string, unknown>;
type Pairs<V = unknown> = Array<[string, V]>;
type QueryRecord = {
  table: string; select: string; eq: Pairs; is: Pairs; neq: Pairs;
  ilike: Pairs<string>; in: Pairs<readonly unknown[]>; order: Pairs<boolean>; limit: number | null;
};
const tables: Record<string, Row[]> = {};
const queries: QueryRecord[] = [];
const fault: { when: ((q: QueryRecord) => boolean) | null; failed: number } = { when: null, failed: 0 };
const RE_METACHARS = /[.*+?^${}()|[\]\\]/g;
function matchesIlike(value: unknown, pattern: string): boolean {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) out += pattern[++i].replace(RE_METACHARS, "\\$&");
    else if (ch === "%") out += ".*";
    else if (ch === "_") out += ".";
    else out += ch.replace(RE_METACHARS, "\\$&");
  }
  return typeof value === "string" && new RegExp(`^${out}$`, "i").test(value);
}
function atPath(row: Row, path: string, test: (value: unknown) => boolean): boolean {
  let current: unknown = row;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) current = current[0];
    if (current == null || typeof current !== "object" || !(segment in current)) return false;
    current = (current as Row)[segment];
  }
  return test(current);
}
function builder(table: string, select: string) {
  const record: QueryRecord = { table, select, eq: [], is: [], neq: [], ilike: [], in: [], order: [], limit: null };
  queries.push(record);
  const predicates: Array<(r: Row) => boolean> = [];
  let rangeWindow: [number, number] | null = null;
  const chain = {
    eq(col: string, val: unknown) {
      record.eq.push([col, val]);
      predicates.push((r) => r[col] === val);
      return chain;
    },
    is(col: string, val: unknown) {
      record.is.push([col, val]);
      predicates.push((r) => atPath(r, col, (value) => (value ?? null) === val));
      return chain;
    },
    neq(col: string, val: unknown) {
      record.neq.push([col, val]);
      predicates.push((r) => atPath(r, col, (value) => value !== val));
      return chain;
    },
    ilike(col: string, pattern: string) {
      record.ilike.push([col, pattern]);
      predicates.push((r) => matchesIlike(r[col], pattern));
      return chain;
    },
    or(expr: string) {
      const clauses = parseOrFilter(expr);
      if (clauses.some((c) => c.op !== "ilike")) throw new Error(`fake supabase: unsupported .or operator in ${expr}`);
      predicates.push((r) => clauses.some((c) => matchesIlike(r[c.col], c.value)));
      return chain;
    },
    in(col: string, values: readonly unknown[]) {
      record.in.push([col, values]);
      predicates.push((r) => values.includes(r[col]));
      return chain;
    },
    order(col: string, opts?: { ascending?: boolean }) {
      record.order.push([col, opts?.ascending !== false]);
      return chain;
    },
    limit(n: number) {
      record.limit = n;
      return chain;
    },
    filter(col: string, op: string, value: string) {
      if (op !== "match") throw new Error(`fake supabase: unsupported filter ${op}`);
      const re = new RegExp(value, "u");
      predicates.push((r) => typeof r[col] === "string" && re.test(r[col] as string));
      return chain;
    },
    range(from: number, to: number) {
      rangeWindow = [from, to];
      return chain;
    },
    then(resolve: (v: { data: Row[] | null; error: { message: string } | null }) => unknown) {
      if (fault.when?.(record)) {
        fault.failed++;
        return Promise.resolve({ data: null, error: { message: "fake read failure" } }).then(resolve as never);
      }
      let rows = (tables[table] ?? []).filter((r) => predicates.every((p) => p(r)));
      for (const [col, ascending] of [...record.order].reverse()) {
        rows = [...rows].sort((a, b) => {
          const [av, bv] = [String(a[col] ?? ""), String(b[col] ?? "")];
          return av === bv ? 0 : (av < bv ? -1 : 1) * (ascending ? 1 : -1);
        });
      }
      if (rangeWindow) rows = rows.slice(rangeWindow[0], rangeWindow[1] + 1);
      if (record.limit != null) rows = rows.slice(0, record.limit);
      return Promise.resolve({ data: rows, error: null }).then(resolve as never);
    },
  };
  return chain;
}
const fakeSupabase = { from: (table: string) => ({ select: (cols: string) => builder(table, cols) }) };
const STUDIO_A = "studio-a";
const STUDIO_B = "studio-b";
const { createClientSpy, getCurrentPractitionerWithStudio, getSessionBlockAreasByBlockIds } = vi.hoisted(() => ({
  createClientSpy: vi.fn(),
  getCurrentPractitionerWithStudio: vi.fn(),
  getSessionBlockAreasByBlockIds: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientSpy }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: vi.fn(() => {
    throw new Error("global search must never use the service role");
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio, getSessionBlockAreasByBlockIds }));
import { globalSearchAction } from "@/app/(app)/global-search-actions";
function activeSession(over: Row = {}) {
  const base = { client_id: "client-1", started_at: "2026-05-01T00:00:00Z", deleted_at: null, record_status: "draft" };
  return { ...base, client: { name: "Ada Lovelace" }, ...over };
}
const MULTI_AREA_BLOCK = { id: "block-multi", session_id: "session-1", studio_id: STUDIO_A, primary_area: "Cheek", deleted_at: null,
  created_at: "2026-05-01T00:00:00Z", session: activeSession() };
function blockWithSession(id: string, session: Row | null, over: Row = {}) {
  const base = { ...MULTI_AREA_BLOCK, id, session_id: `session-${id}`, primary_area: "Sideburn", created_at: "2026-09-01T00:00:00Z" };
  return { ...base, session, ...over };
}
function childAreaFor(blockId: string, over: Row = {}) {
  return { session_block_id: blockId, studio_id: STUDIO_A, area: "Sideburn", created_at: "2026-09-01T00:00:00Z", ...over };
}
beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(tables)) delete tables[key];
  queries.length = 0;
  fault.when = null;
  fault.failed = 0;
  tables.session_blocks = [{ ...MULTI_AREA_BLOCK }];
  tables.session_block_areas = [
    childAreaFor("block-multi", { area: "Cheek", created_at: "2026-05-01T00:00:00Z" }),
    childAreaFor("block-multi", { created_at: "2026-05-01T00:00:01Z" }),
  ];
  createClientSpy.mockResolvedValue(fakeSupabase);
  getCurrentPractitionerWithStudio.mockResolvedValue({ studio: { id: STUDIO_A } });
  getSessionBlockAreasByBlockIds.mockImplementation(async (ids: readonly string[]) => {
    const areas = [{ area: "Cheek", laterality: "left" }, { area: "Sideburn", laterality: "right" }];
    return new Map(ids.filter((id) => id === "block-multi").map((id) => [id, areas] as const));
  });
});
async function search(q: string) {
  const res = await globalSearchAction(q);
  expect(res.ok).toBe(true);
  return res.ok ? res.results : [];
}
function memories(results: Awaited<ReturnType<typeof search>>) {
  return results.filter((r) => r.type === "memory");
}
async function memoryIds(q: string) {
  return memories(await search(q)).map((m) => m.id);
}
function queriesFor(table: string) {
  return queries.filter((q) => q.table === table);
}
describe("a secondary structured area makes the treatment findable", () => {
  it("finds the block when ONLY a child area matches, with the complete label and session link", async () => {
    const mem = memories(await search("Sideburn"));
    expect(mem).toHaveLength(1);
    expect(mem[0].id).toBe("memory:block:block-multi");
    expect(mem[0].title).toBe("Ada Lovelace");
    expect(mem[0].subtitle).toBe("Session · Left Cheek · Right Sideburn");
    expect(mem[0].href).toBe("/clients/client-1/sessions/session-1");
  });
  it.each([
    ["sideburn", 1], ["SIDEBURN", 1], ["sIdEbUrN", 1], ["burn", 1], ["Nostril", 0],
  ] as const)("ILIKE child-area match for %s yields %i results", async (q, count) => {
    expect(memories(await search(q))).toHaveLength(count);
  });
});
describe("a block matched by BOTH paths is one result", () => {
  it("dedupes the parent/child duplicate, selects the same columns on both paths and resolves areas exactly once", async () => {
    const mem = memories(await search("Cheek"));
    expect(mem).toHaveLength(1);
    expect(mem[0].id).toBe("memory:block:block-multi");
    expect(mem[0].subtitle).toBe("Session · Left Cheek · Right Sideburn");
    expect(getSessionBlockAreasByBlockIds).toHaveBeenCalledTimes(1);
    expect(getSessionBlockAreasByBlockIds).toHaveBeenCalledWith(["block-multi"], STUDIO_A);
    const blockQueries = queriesFor("session_blocks");
    expect(blockQueries).toHaveLength(2);
    expect(blockQueries[0].select).toBe(blockQueries[1].select);
  });
});
describe("tenant isolation and parent integrity", () => {
  it("scopes the child-area query and parent-block fetch to the studio, excluding soft-deleted, via the user client", async () => {
    await search("Sideburn");
    const [areaQuery] = queriesFor("session_block_areas");
    expect(areaQuery.eq).toContainEqual(["studio_id", STUDIO_A]);
    expect(areaQuery.ilike).toContainEqual(["area", "%Sideburn%"]);
    expect(areaQuery.limit).toBeGreaterThan(0);
    const parent = queriesFor("session_blocks").find((q) => q.in.length > 0);
    expect(parent!.eq).toContainEqual(["studio_id", STUDIO_A]);
    expect(parent!.is).toContainEqual(["deleted_at", null]);
    expect(parent!.limit).toBeGreaterThan(0);
    expect(createClientSpy).toHaveBeenCalled();
    const { createAdminClient } = await import("@/lib/supabase/admin-server");
    expect(createAdminClient).not.toHaveBeenCalled();
  });
  it("a foreign-studio area never surfaces its block", async () => {
    const session = activeSession({ client_id: "client-b", client: { name: "Other Studio Client" } });
    tables.session_blocks.push(blockWithSession("block-foreign", session, { studio_id: STUDIO_B }));
    tables.session_block_areas.push(childAreaFor("block-foreign", { studio_id: STUDIO_B }));
    const mem = memories(await search("Sideburn"));
    expect(mem.map((m) => m.id)).toEqual(["memory:block:block-multi"]);
    expect(JSON.stringify(mem)).not.toContain("Other Studio Client");
  });
  it("a soft-deleted parent is excluded even when its child area matches", async () => {
    const over = { primary_area: "Jaw", deleted_at: "2026-05-03T00:00:00Z" };
    tables.session_blocks.push(blockWithSession("block-deleted", activeSession(), over));
    tables.session_block_areas.push(childAreaFor("block-deleted"));
    expect(await memoryIds("Sideburn")).toEqual(["memory:block:block-multi"]);
  });
  it("an orphaned child pointing at no live parent produces nothing", async () => {
    tables.session_block_areas.push(childAreaFor("block-that-does-not-exist", { area: "Nostril" }));
    expect(await memoryIds("Nostril")).toEqual([]);
  });
});
describe("only ACTIVE parent sessions are searchable", () => {
  it.each([
    ["active direct", {}, false, true],
    ["active SECONDARY-area", {}, true, true],
    ["SOFT-DELETED direct", { deleted_at: "2026-09-02T00:00:00Z" }, false, false],
    ["SOFT-DELETED child-area", { deleted_at: "2026-09-02T00:00:00Z" }, true, false],
    ["VOID direct", { record_status: "void" }, false, false],
    ["VOID child-area", { record_status: "void" }, true, false],
    ["'finalized' (still LIVE) direct", { record_status: "finalized" }, false, true],
  ] as const)("a %s session match is included: %s", async (_label, over, viaChild, included) => {
    tables.session_blocks.push(blockWithSession("blk", activeSession(over), viaChild ? { primary_area: "Jaw" } : {}));
    if (viaChild) tables.session_block_areas.push(childAreaFor("blk"));
    expect((await memoryIds("Sideburn")).includes("memory:block:blk")).toBe(included);
  });
  it("a MALFORMED or missing parent never produces a result or a broken href", async () => {
    tables.session_blocks.push(
      blockWithSession("blk-null-parent", null),
      blockWithSession("blk-no-client", activeSession({ client_id: null })),
    );
    const results = await search("Sideburn");
    expect(memories(results).map((m) => m.id)).toEqual(["memory:block:block-multi"]);
    expect(results.map((r) => r.href).join(" ")).not.toMatch(/undefined|null/);
  });
  it("the parent filters are applied by the QUERY, on BOTH block paths and the next-session-note path", async () => {
    await search("Sideburn");
    const blockQueries = queriesFor("session_blocks");
    expect(blockQueries.length).toBe(2);
    for (const q of blockQueries) {
      expect(q.select).toContain("sessions!inner");
      expect(q.is).toContainEqual(["deleted_at", null]);
      expect(q.is).toContainEqual(["session.deleted_at", null]);
      expect(q.neq).toContainEqual(["session.record_status", "void"]);
    }
    const [noteQuery] = queriesFor("sessions");
    expect(noteQuery.is).toContainEqual(["deleted_at", null]);
    expect(noteQuery.neq).toContainEqual(["record_status", "void"]);
  });
});
describe("inactive records never consume a treatment-memory slot", () => {
  it("four NEWER inactive matches do not displace older ACTIVE ones", async () => {
    for (let i = 0; i < 4; i++) {
      tables.session_blocks.push(
        blockWithSession(`blk-dead-${i}`, activeSession({ deleted_at: "2026-12-31T00:00:00Z" }), {
          created_at: `2026-12-0${i + 1}T00:00:00Z`,
        }),
        blockWithSession(`blk-void-${i}`, activeSession({ record_status: "void" }), { created_at: `2026-11-0${i + 1}T00:00:00Z` }),
      );
    }
    for (let i = 0; i < 3; i++) {
      tables.session_blocks.push(blockWithSession(`blk-live-${i}`, activeSession(), { created_at: `2026-06-0${i + 1}T00:00:00Z` }));
    }
    const ids = await memoryIds("Sideburn");
    expect(ids.some((id) => id.includes("dead") || id.includes("void"))).toBe(false);
    expect(ids).toEqual(expect.arrayContaining(["memory:block:blk-live-2", "memory:block:blk-live-1", "memory:block:blk-live-0"]));
    expect(ids.length).toBeLessThanOrEqual(4);
  });
  it("ordering among the surviving ACTIVE rows is still newest-first", async () => {
    for (let i = 0; i < 3; i++) {
      tables.session_blocks.push(blockWithSession(`blk-ord-${i}`, activeSession(), { created_at: `2026-06-0${i + 1}T00:00:00Z` }));
    }
    const dead = blockWithSession("blk-ord-dead", activeSession({ record_status: "void" }), { created_at: "2026-12-31T00:00:00Z" });
    tables.session_blocks.push(dead);
    const ordered = (await memoryIds("Sideburn")).filter((id) => id.includes("blk-ord-"));
    expect(ordered).toEqual(["memory:block:blk-ord-2", "memory:block:blk-ord-1", "memory:block:blk-ord-0"]);
  });
});
describe("caps and query shape", () => {
  it("never exceeds the memory or total cap, with ONE child-area query and ONE parent fetch however many areas match", async () => {
    for (let i = 0; i < 12; i++) {
      const created_at = `2026-04-${String(i + 1).padStart(2, "0")}T00:00:00Z`;
      tables.session_blocks.push({ ...MULTI_AREA_BLOCK, id: `block-${i}`, primary_area: "Jaw", created_at });
      tables.session_block_areas.push(childAreaFor(`block-${i}`, { created_at }));
    }
    const results = await search("Sideburn");
    const mem = memories(results);
    expect(results.length).toBeLessThanOrEqual(12);
    expect(mem.length).toBeLessThanOrEqual(4);
    expect(new Set(mem.map((m) => m.id)).size).toBe(mem.length);
    expect(mem[0].id).toBe("memory:block:block-multi");
    expect(queriesFor("session_block_areas")).toHaveLength(1);
    expect(queriesFor("session_blocks")).toHaveLength(2);
  });
  it("clients are still reachable alongside memory results", async () => {
    const client = { id: "client-1", studio_id: STUDIO_A, name: "Sideburn Sam", email: "sam@example.test", archived_at: null };
    tables.clients = [client];
    const results = await search("Sideburn");
    expect(results.filter((r) => r.type === "client")).toHaveLength(1);
    expect(memories(results)).toHaveLength(1);
  });
  it("skips the parent fetch entirely when no child area matched", async () => {
    await search("Nostril");
    expect(queriesFor("session_block_areas")).toHaveLength(1);
    expect(queriesFor("session_blocks")).toHaveLength(1);
  });
});
describe("sanitized result shape", () => {
  it("emits only the safe result fields and no clinical body text", async () => {
    const notes = { caution_note: "PATIENT REPORTED A BURN — do not repeat", reaction_notes: "significant erythema noted" };
    tables.session_blocks = [{ ...MULTI_AREA_BLOCK, ...notes }];
    const mem = memories(await search("Sideburn"));
    expect(Object.keys(mem[0]).sort()).toEqual(["date", "href", "id", "subtitle", "title", "type"]);
    expect(mem[0].subtitle).toBe("Recorded caution · Left Cheek · Right Sideburn");
    const serialized = JSON.stringify(mem);
    expect(serialized).not.toContain("do not repeat");
    expect(serialized).not.toContain("erythema");
    expect(serialized).not.toContain("studio_id");
  });
});
describe("a failed non-client read fails the search, never shows as nothing", () => {
  const has = (q: QueryRecord, kind: "eq" | "in", col: string) => q[kind].some(([c]) => c === col);
  function seedEveryCategory() {
    tables.clients = [{ id: "client-1", studio_id: STUDIO_A, name: "Ada Lovelace", email: null, phone: null, archived_at: null }];
    const session = activeSession({ started_at: "2026-05-02T00:00:00Z" });
    tables.sessions = [{ id: "session-9", studio_id: STUDIO_A, next_session_note: "Sideburn touch-up", ...session }];
    tables.record_keeping_sterile_items = [
      { id: "sterile-1", studio_id: STUDIO_A, item_description: "Sideburn probe pack", lot_number: "L1", date_purchased: "2026-05-01" },
    ];
    tables.record_keeping_disinfectants = [
      { id: "dis-1", studio_id: STUDIO_A, disinfectant_name: "Sideburn wipe", date_prepared: "2026-05-01" },
    ];
    tables.services = [{ id: "service-1", studio_id: STUDIO_A, name: "Sideburn cleanup" }];
    tables.appointments = [{
      id: "appt-1", studio_id: STUDIO_A, client_id: "client-1", service_id: "service-1", status: "confirmed",
      starts_at: "2026-05-03T00:00:00Z", client: { name: "Ada Lovelace" }, service: { name: "Sideburn cleanup" },
    }];
  }
  const cases: Array<[string, string, (q: QueryRecord) => boolean]> = [
    ["session blocks (direct)", "Sideburn", (q) => q.table === "session_blocks" && !has(q, "in", "id")],
    ["session block areas", "Sideburn", (q) => q.table === "session_block_areas"],
    ["the child-area parent blocks", "Sideburn", (q) => q.table === "session_blocks" && has(q, "in", "id")],
    ["session notes", "Sideburn", (q) => q.table === "sessions"],
    ["sterile items", "Sideburn", (q) => q.table === "record_keeping_sterile_items"],
    ["disinfectants", "Sideburn", (q) => q.table === "record_keeping_disinfectants"],
    ["services", "Sideburn", (q) => q.table === "services"],
    ["appointments by service", "Sideburn", (q) => q.table === "appointments" && has(q, "in", "service_id")],
    ["appointments by client", "Ada", (q) => q.table === "appointments" && has(q, "in", "client_id")],
    ["appointments by status", "confirmed", (q) => q.table === "appointments" && has(q, "eq", "status")],
  ];
  it.each(cases)("a failed %s read fails the search (%j)", async (_label, query, when) => {
    seedEveryCategory();
    fault.when = when;
    expect(await globalSearchAction(query)).toEqual({ ok: false });
    expect(fault.failed).toBe(1);
  });
  it.each(cases)("control: the %s read returns results when it does not fail (%j)", async (_label, query, when) => {
    seedEveryCategory();
    const res = await globalSearchAction(query);
    expect(res.ok).toBe(true);
    expect(queries.some(when)).toBe(true);
    expect(res.ok && res.results.some((r) => r.type !== "page")).toBe(true);
  });
});
