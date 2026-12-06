import { describe, expect, it } from "vitest";
import {
  fetchAllRows,
  assertDeterministicOrder,
  EXPORT_PAGE_SIZE,
  type PageResult,
} from "@/lib/export/paginate";

type Row = { id: string; name: string };

function makeRows(n: number, name: (i: number) => string = (i) => `row-${i}`): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `id-${String(i).padStart(6, "0")}`,
    name: name(i),
  }));
}

function pageSource(rows: Row[], pageSize = EXPORT_PAGE_SIZE) {
  let calls = 0;
  const factory = (from: number, to: number): PromiseLike<PageResult<Row>> => {
    calls++;
    const end = Math.min(to, from + pageSize - 1);
    return Promise.resolve({ data: rows.slice(from, end + 1), error: null });
  };
  return { factory, callCount: () => calls };
}

describe("E1 — a source larger than one page exports every row", () => {
  it("1001 rows: all 1001 are returned, not the first 1000", async () => {
    const rows = makeRows(1001);
    const { factory } = pageSource(rows);
    const { data, error } = await fetchAllRows(factory);
    expect(error).toBeNull();
    expect(data).toHaveLength(1001);
    expect(data![1000].id).toBe(rows[1000].id);
  });

  it("2500 rows across three pages", async () => {
    const { factory, callCount } = pageSource(makeRows(2500));
    const { data } = await fetchAllRows(factory);
    expect(data).toHaveLength(2500);
    expect(callCount()).toBe(3);
  });

  it("an exact multiple asks once more and stops on the empty page", async () => {
    const { factory, callCount } = pageSource(makeRows(2000));
    const { data } = await fetchAllRows(factory);
    expect(data).toHaveLength(2000);
    expect(callCount()).toBe(3);
  });

  it("an empty table returns an empty array, never an error", async () => {
    const { data, error } = await fetchAllRows(pageSource([]).factory);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });
});

describe("E2 — pages do not overlap", () => {
  it("no duplicate ids across a multi-page read", async () => {
    const { data } = await fetchAllRows(pageSource(makeRows(3001)).factory);
    const ids = data!.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("E3 — a non-unique sort still paginates deterministically", () => {
  it("every row survives when the primary sort value repeats across the boundary", async () => {
    const rows = makeRows(1500, () => "same-name");
    const { data } = await fetchAllRows(pageSource(rows).factory);
    expect(data).toHaveLength(1500);
    expect(new Set(data!.map((r) => r.id)).size).toBe(1500);
    expect(data!.map((r) => r.id)).toEqual(rows.map((r) => r.id));
  });

  it("the ordering contract rejects a read whose last sort column is not the tiebreak", () => {
    expect(() => assertDeterministicOrder("clients", ["name"])).toThrow(
      /final ordering column must be "id"/,
    );
    expect(() =>
      assertDeterministicOrder("clients", ["name", "id"]),
    ).not.toThrow();
  });
});

describe("E4 — a parent page boundary must not delete child rows", () => {
  const sessions = makeRows(1001);
  const lateSessionId = sessions[1000].id;
  const entries = [
    { id: "e-early", session_id: sessions[0].id },
    { id: "e-late", session_id: lateSessionId },
  ];
  const keepEntries = (sessionRows: Row[]) => {
    const active = new Set(sessionRows.map((s) => s.id));
    return entries.filter((e) => active.has(e.session_id));
  };

  it("paginated sessions keep the child row whose session is on page 2", async () => {
    const { data } = await fetchAllRows(pageSource(sessions).factory);
    expect(keepEntries(data!).map((e) => e.id)).toEqual(["e-early", "e-late"]);
  });

  it("NEGATIVE CONTROL: a truncated parent read silently drops that child", () => {
    const truncated = sessions.slice(0, EXPORT_PAGE_SIZE);
    expect(keepEntries(truncated).map((e) => e.id)).toEqual(["e-early"]);
  });
});

describe("E5 — a failed page fails the whole read", () => {
  it("an error on page 2 returns an error, never the first page as the table", async () => {
    const rows = makeRows(2500);
    const factory = (from: number, to: number): PromiseLike<PageResult<Row>> => {
      if (from > 0) {
        return Promise.resolve({
          data: null,
          error: { message: "connection reset" },
        });
      }
      return Promise.resolve({
        data: rows.slice(from, Math.min(to, from + EXPORT_PAGE_SIZE - 1) + 1),
        error: null,
      });
    };
    const { data, error } = await fetchAllRows(factory);
    expect(data).toBeNull();
    expect(error?.message).toBe("connection reset");
  });

  it("a runaway read refuses rather than returning a capped set", async () => {
    const always = (): PromiseLike<PageResult<Row>> =>
      Promise.resolve({ data: makeRows(10), error: null });
    const { data, error } = await fetchAllRows(always, {
      pageSize: 10,
      maxPages: 3,
    });
    expect(data).toBeNull();
    expect(error?.message).toMatch(/refusing to return a partial table/);
  });
});

describe("page size matches the server cap", () => {
  it("EXPORT_PAGE_SIZE equals supabase/config.toml max_rows", async () => {
    const { readFileSync } = await import("node:fs");
    const cfg = readFileSync("supabase/config.toml", "utf8");
    const m = cfg.match(/^max_rows\s*=\s*(\d+)/m);
    expect(m, "max_rows must be declared in supabase/config.toml").not.toBeNull();
    expect(EXPORT_PAGE_SIZE).toBeLessThanOrEqual(Number(m![1]));
  });
});

function shiftingSource(
  initial: Row[],
  mutate: (rows: Row[], call: number, from: number) => void,
  pageSize = EXPORT_PAGE_SIZE,
) {
  const rows = [...initial];
  const ranges: Array<[number, number]> = [];
  const factory = (from: number, to: number): PromiseLike<PageResult<Row>> => {
    mutate(rows, ranges.length, from);
    ranges.push([from, to]);
    const end = Math.min(to, from + pageSize - 1);
    return Promise.resolve({ data: rows.slice(from, end + 1), error: null });
  };
  return { factory, ranges, current: () => [...rows] };
}

const byId = { rowKey: (r: Row) => r.id };

describe("E6 — a table that shifts between pages is never returned as complete", () => {
  it("a row deleted before the next offset: every surviving row is returned once", async () => {
    const initial = makeRows(2500);
    const deleted = initial[10].id;
    const survivor = initial[1000].id;
    const src = shiftingSource(initial, (rows, call) => {
      if (call === 1) rows.splice(10, 1);
    });
    const { data, error } = await fetchAllRows(src.factory, byId);
    expect(error).toBeNull();
    const ids = data!.map((r) => r.id);
    expect(ids).toContain(survivor);
    expect(ids).not.toContain(deleted);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(src.current().map((r) => r.id));
  });

  it("a row inserted before the next offset: no row is returned twice", async () => {
    const initial = makeRows(2500);
    const src = shiftingSource(initial, (rows, call) => {
      if (call === 1) rows.splice(0, 0, { id: "id-000000-new", name: "new" });
    });
    const { data, error } = await fetchAllRows(src.factory, byId);
    expect(error).toBeNull();
    const ids = data!.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of initial) expect(ids).toContain(r.id);
    expect(ids).toEqual(src.current().map((r) => r.id));
  });

  it("a table that keeps moving is refused after the bounded restarts", async () => {
    let n = 0;
    const src = shiftingSource(makeRows(2500), (rows, _call, from) => {
      if (from > 0) rows.splice(0, 0, { id: `id-000000-new-${n++}`, name: "new" });
    });
    const { data, error } = await fetchAllRows(src.factory, byId);
    expect(data).toBeNull();
    expect(error?.message).toMatch(/changed while it was being read/);
    expect(error?.message).toMatch(/refusing to return a partial table/);
    expect(src.ranges.filter(([from]) => from === 0)).toHaveLength(3);
  });

  it("a boundary row without a key is refused, not compared as undefined", async () => {
    const src = shiftingSource(makeRows(1500), () => {});
    const { data, error } = await fetchAllRows(src.factory, {
      rowKey: () => undefined as unknown as string,
    });
    expect(data).toBeNull();
    expect(error?.message).toMatch(/no row key/);
  });

  it("CONTROL — an unchanged table returns exactly its rows, one overlapping row per page", async () => {
    const initial = makeRows(2500);
    const src = shiftingSource(initial, () => {});
    const { data, error } = await fetchAllRows(src.factory, byId);
    expect(error).toBeNull();
    expect(data!.map((r) => r.id)).toEqual(initial.map((r) => r.id));
    expect(src.ranges).toEqual([
      [0, 999],
      [999, 1998],
      [1998, 2997],
    ]);
  });

  it("CONTROL — without a rowKey the read is unchanged: disjoint ranges, no boundary check", async () => {
    const initial = makeRows(2500);
    const skipped = initial[1000].id;
    const src = shiftingSource(initial, (rows, call) => {
      if (call === 1) rows.splice(10, 1);
    });
    const { data, error } = await fetchAllRows(src.factory);
    expect(error).toBeNull();
    expect(src.ranges).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
    expect(data).toHaveLength(2499);
    expect(data!.map((r) => r.id)).not.toContain(skipped);
  });
});

describe("E7 — every exported read is boundary-checked by default", () => {
  function exportSource(initial: Row[], mutate: (rows: Row[], call: number) => void) {
    const rows = [...initial];
    let call = 0;
    const factory = (from: number, to: number) => {
      mutate(rows, call++);
      const url = new URL("http://stub/clients");
      url.searchParams.set("select", "id, name");
      const end = Math.min(to, from + EXPORT_PAGE_SIZE - 1);
      return Object.assign(
        Promise.resolve({ data: rows.slice(from, end + 1), error: null }),
        { url },
      );
    };
    return { factory, current: () => [...rows] };
  }

  it("fetchExportRows keys on id without being asked: a mid-read delete loses no survivor", async () => {
    const { fetchExportRows } = await import("@/lib/export/provenance");
    const initial = makeRows(2500);
    const src = exportSource(initial, (rows, call) => {
      if (call === 1) rows.splice(10, 1);
    });
    const { data, error } = await fetchExportRows("clients", src.factory);
    expect(error).toBeNull();
    expect(data!.map((r) => r.id)).toEqual(src.current().map((r) => r.id));
    expect(data!.map((r) => r.id)).toContain(initial[1000].id);
  });

  it("a resource without an id column must name its own key, or the read is refused", async () => {
    const { fetchExportRows } = await import("@/lib/export/provenance");
    const keyless = makeRows(1500).map(({ name }, i) => ({ client_id: `c-${String(i).padStart(6, "0")}`, name }));
    const factory = (from: number, to: number) => {
      const url = new URL("http://stub/client_budget_context");
      url.searchParams.set("select", "client_id, name");
      return Object.assign(
        Promise.resolve({ data: keyless.slice(from, Math.min(to, from + EXPORT_PAGE_SIZE - 1) + 1), error: null }),
        { url },
      );
    };
    const refused = await fetchExportRows("client_budget_context", factory);
    expect(refused.data).toBeNull();
    expect(refused.error?.message).toMatch(/no row key/);

    const keyed = await fetchExportRows("client_budget_context", factory, {
      rowKey: (r) => r.client_id,
    });
    expect(keyed.error).toBeNull();
    expect(keyed.data).toHaveLength(1500);
  });
});

describe("E8 — a keyed read keeps the documented row capacity (Codex P2 4351023375)", () => {
  const small = { pageSize: 10, maxPages: 3 };

  it("29 rows (capacity - 1) are returned, as the unkeyed read returns them", async () => {
    const rows = makeRows(29);
    const unkeyed = await fetchAllRows(pageSource(rows, 10).factory, small);
    expect(unkeyed.data).toHaveLength(29);
    const keyed = await fetchAllRows(pageSource(rows, 10).factory, { ...small, ...byId });
    expect(keyed.error).toBeNull();
    expect(keyed.data!.map((r) => r.id)).toEqual(rows.map((r) => r.id));
  });

  it("30 rows (capacity) are refused, as the unkeyed read refuses them", async () => {
    const rows = makeRows(30);
    const unkeyed = await fetchAllRows(pageSource(rows, 10).factory, small);
    expect(unkeyed.data).toBeNull();
    const keyed = await fetchAllRows(pageSource(rows, 10).factory, { ...small, ...byId });
    expect(keyed.data).toBeNull();
    expect(keyed.error?.message).toMatch(/refusing to return a partial table/);
  });

  it("a keyed read with pageSize 1 is refused before any request: the overlap would never advance", async () => {
    const { factory, callCount } = pageSource(makeRows(5), 1);
    const { data, error } = await fetchAllRows(factory, { pageSize: 1, maxPages: 10, ...byId });
    expect(data).toBeNull();
    expect(error?.message).toMatch(/page size of at least 2/);
    expect(error?.message).toMatch(/refusing to return a partial table/);
    expect(callCount()).toBe(0);
  });
});
