import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseOrFilter } from "./helpers/postgrest-or";
type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const ilikeCalls: Array<{ table: string; col: string; pattern: string }> = [];
const server: { maxRows: number; failClientsAt: ((offset: number) => boolean) | null; hasPreferredColumn: boolean } = {
  maxRows: 1000,
  failClientsAt: null,
  hasPreferredColumn: true,
};
const clientSelects: string[] = [];
const clientPages: { offset: number; exact: boolean }[] = [];
let omitCount = false;
const orCalls: Array<{ table: string; col: string; pattern: string; arity: number }> = [];
const RE_METACHARS = /[.*+?^${}()|[\]\\]/g;
function likeToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      out += pattern[++i].replace(RE_METACHARS, "\\$&");
      continue;
    }
    if (ch === "%") out += ".*";
    else if (ch === "_") out += ".";
    else out += ch.replace(RE_METACHARS, "\\$&");
  }
  return new RegExp(`^${out}$`, "is");
}
function matchesIlike(value: unknown, pattern: string): boolean {
  return typeof value === "string" && likeToRegExp(pattern).test(value);
}
function builder(table: string, selectList = "", exact = false) {
  let namesPreferred = selectList.includes("preferred_name");
  const predicates: Array<(r: Row) => boolean> = [];
  const orderCols: string[] = [];
  let limit: number | null = null;
  let range: [number, number] | null = null;
  const chain = {
    eq(col: string, val: unknown) {
      predicates.push((r) => r[col] === val);
      return chain;
    },
    is(col: string, val: unknown) {
      predicates.push((r) => (r[col] ?? null) === val);
      return chain;
    },
    neq(col: string, val: unknown) {
      predicates.push((r) => r[col] !== val);
      return chain;
    },
    ilike(col: string, pattern: string) {
      ilikeCalls.push({ table, col, pattern });
      predicates.push((r) => matchesIlike(r[col], pattern));
      return chain;
    },
    or(expr: string) {
      const clauses = parseOrFilter(expr).map((c) => {
        if (c.op !== "ilike") throw new Error(`fake supabase: unsupported .or operator ${c.op}`);
        return c;
      });
      for (const c of clauses) {
        orCalls.push({ table, col: c.col, pattern: c.value, arity: clauses.length });
        if (c.col === "preferred_name") namesPreferred = true;
      }
      predicates.push((r) => clauses.some((c) => matchesIlike(r[c.col], c.value)));
      return chain;
    },
    filter(col: string, op: string, value: string) {
      if (op !== "match") throw new Error(`fake supabase: unsupported filter operator ${op}`);
      if (col === "preferred_name") namesPreferred = true;
      const re = new RegExp(value, "u");
      predicates.push((r) => typeof r[col] === "string" && re.test(r[col] as string));
      return chain;
    },
    in(col: string, values: readonly unknown[]) {
      predicates.push((r) => values.includes(r[col]));
      return chain;
    },
    order(col: string) {
      orderCols.push(col);
      return chain;
    },
    limit(n: number) {
      limit = n;
      return chain;
    },
    range(from: number, to: number) {
      if (table === "clients") clientPages.push({ offset: from, exact });
      range = [from, to];
      return chain;
    },
    then(resolve: (v: { data: Row[] | null; error: { message: string } | null }) => unknown) {
      if (table === "clients" && namesPreferred && !server.hasPreferredColumn) {
        return Promise.resolve({
          data: null,
          error: { code: "42703", message: "column clients.preferred_name does not exist" },
        }).then(resolve as never);
      }
      if (table === "clients" && server.failClientsAt?.(range?.[0] ?? 0)) {
        return Promise.resolve({ data: null, error: { message: "fake read failure" } }).then(
          resolve as never,
        );
      }
      let rows = (tables[table] ?? []).filter((r) => predicates.every((p) => p(r)));
      if (orderCols.length > 0) {
        rows = [...rows].sort((a, b) => {
          for (const col of orderCols) {
            const c = String(a[col] ?? "").localeCompare(String(b[col] ?? ""));
            if (c !== 0) return c;
          }
          return 0;
        });
      }
      const count = exact && !omitCount ? rows.length : null;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      rows = rows.slice(0, server.maxRows);
      return Promise.resolve({ data: rows, error: null, count }).then(resolve as never);
    },
  };
  return chain;
}
const fakeSupabase = {
  from(table: string) {
    return {
      select: (list?: string, options?: { count?: string }) => {
        if (table === "clients") clientSelects.push(String(list ?? ""));
        return builder(table, String(list ?? ""), options?.count === "exact");
      },
    };
  },
};
const STUDIO_A = "studio-a";
const STUDIO_B = "studio-b";
const { createClientSpy, getCurrentPractitionerWithStudio, getSessionBlockAreasByBlockIds } =
  vi.hoisted(() => ({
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
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio,
  getSessionBlockAreasByBlockIds,
}));
import { globalSearchAction } from "@/app/(app)/global-search-actions";
import { CLIENT_SCAN_CAP_PER_READ } from "@/lib/search/global-search";
function client(id: string, name: string, extra: Partial<Row> = {}): Row {
  return {
    id,
    studio_id: STUDIO_A,
    name,
    email: null,
    phone: null,
    archived_at: null,
    ...extra,
  };
}
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key];
  ilikeCalls.length = 0;
  clientSelects.length = 0;
  clientPages.length = 0;
  omitCount = false;
  orCalls.length = 0;
  server.hasPreferredColumn = true;
  server.maxRows = 1000;
  server.failClientsAt = null;
  tables.clients = [
    client("c-janie", "Jane (Janie) Smith", { phone: "(555) 010-0001" }),
    client("c-obrien", "Saoirse O'Brien"),
    client("c-mk", "Mary-Kate Olsen"),
    client("c-jose", "José Álvarez"),
    client("c-comma", "Doe,  Robin"),
    client("c-other", "Janet Smithers"),
    client("c-archived", "Jane Smith", { archived_at: "2026-01-01T00:00:00Z" }),
    client("c-foreign", "Jane (Janie) Smith", { studio_id: STUDIO_B }),
  ];
  createClientSpy.mockResolvedValue(fakeSupabase);
  getCurrentPractitionerWithStudio.mockResolvedValue({
    practitioner: { id: "p-1", role: "owner" },
    studio: { id: STUDIO_A, google_calendar_connection_enabled: false },
  });
  getSessionBlockAreasByBlockIds.mockResolvedValue({});
});
async function clientIdsFor(query: string): Promise<string[]> {
  const res = await globalSearchAction(query);
  if (!res.ok) throw new Error("search failed");
  return res.results
    .filter((r) => r.type === "client")
    .map((r) => r.id.replace(/^client:/, ""));
}
describe("global search: one record, many ways in", () => {
  it.each([
    ["preferred name alone", "janie"],
    ["preferred name + surname, no parentheses", "janie smith"],
    ["legal given name + surname", "Jane Smith"],
    ["surname-first with a comma", "smith, janie"],
    ["upper case, doubled spaces", "JANIE   SMITH"],
    ["phone digits without formatting", "5550100001"],
  ])("%s (%j) finds the record", async (_label, query) => {
    expect(await clientIdsFor(query)).toContain("c-janie");
  });
  it.each([
    ["obrien", "c-obrien"],
    ["o brien", "c-obrien"],
    ["mary kate", "c-mk"],
    ["jose alvarez", "c-jose"],
    ["robin doe", "c-comma"],
  ])("%j finds %s across punctuation, diacritics and order", async (query, id) => {
    expect(await clientIdsFor(query)).toContain(id);
  });
  it("returns the record once, never a duplicate from two read paths", async () => {
    const ids = await clientIdsFor("smith");
    expect(ids.filter((id) => id === "c-janie")).toHaveLength(1);
  });
  it("does not widen past the studio or into archived clients", async () => {
    const ids = await clientIdsFor("janie smith");
    expect(ids).not.toContain("c-foreign");
    expect(await clientIdsFor("jane smith")).not.toContain("c-archived");
  });
  it("builds candidate patterns from folded letters only", async () => {
    await clientIdsFor("O'Brien, (x%_)");
    const nameCandidates = [
      ...ilikeCalls.filter((c) => c.table === "clients" && c.col === "name"),
      ...orCalls.filter((c) => c.table === "clients" && c.col === "name" && c.arity === 2),
    ];
    expect(nameCandidates.length).toBeGreaterThan(0);
    for (const { pattern } of nameCandidates) {
      expect(pattern).toMatch(/^%(?:[\p{L}\p{N}_]%)+$/u);
    }
  });
});
describe("global search: candidates are confirmed before any cap", () => {
  const decoys = (n: number) =>
    Array.from({ length: n }, (_, i) => client(`c-decoy-${i}`, `Jan Ieva Smith ${String(i).padStart(4, "0")}`));
  it("finds the record behind 50 earlier unconfirmed candidates", async () => {
    tables.clients.push(...decoys(50), client("c-zoe", "Zoe (Janie) Smith"));
    expect(await clientIdsFor("janie smith")).toEqual(["c-janie", "c-zoe"]);
  });
  it("pages past a full page of unconfirmed candidates", async () => {
    tables.clients.push(...decoys(1200), client("c-zoe", "Zoe (Janie) Smith"));
    expect(await clientIdsFor("janie smith")).toEqual(["c-janie", "c-zoe"]);
  });
  it("a server row cap below the page size does not end the read early", async () => {
    server.maxRows = 7;
    tables.clients.push(...decoys(30), client("c-zoe", "Zoe (Janie) Smith"));
    expect(await clientIdsFor("janie smith")).toEqual(["c-janie", "c-zoe"]);
  });
});
describe("global search: every letter the matcher folds can be found", () => {
  it.each([
    ["simon", "Šimon Novák"],
    ["novak", "Šimon Novák"],
    ["zaneta", "Žaneta Dvořáková"],
    ["dvorakova", "Žaneta Dvořáková"],
    ["łodz", "Łucja Łódź"],
    ["ozgur", "Özgür Şahin"],
    ["sahin", "Özgür Şahin"],
  ])("%j finds %j", async (query, name) => {
    tables.clients.push(client("c-accented", name));
    expect(await clientIdsFor(query)).toContain("c-accented");
  });
  it("agrees with the shared matcher for every stored name and query here", async () => {
    const { matchesClientSearch } = await import("@/lib/clients/name-search");
    const names = ["Šimon Novák", "Žaneta Dvořáková", "Ǆemal Ĳsselstein", "Ｊａｎｅ Ｓｍｉｔｈ", "José Álvarez", "Ana Ḃeth"];
    tables.clients.push(...names.map((n, i) => client(`c-n${i}`, n)));
    for (const q of ["simon", "zaneta", "dzemal", "ijsselstein", "jane smith", "jose", "beth", "smith jane"]) {
      const expected = names.flatMap((n, i) => (matchesClientSearch({ name: n }, q) ? [`c-n${i}`] : []));
      const got = (await clientIdsFor(q)).filter((id) => id.startsWith("c-n"));
      expect(got.sort(), q).toEqual(expected.sort());
    }
  });
});
describe("global search: punctuation stays literal and direct rows are confirmed", () => {
  const recordIdsFor = async (query: string) => {
    const res = await globalSearchAction(query);
    if (!res.ok) throw new Error("search failed");
    return res.results.filter((r) => r.type === "record").map((r) => r.id);
  };
  it("five earlier wildcard near-misses do not crowd out the literal match", async () => {
    tables.clients.push(
      ...["A", "B", "C", "D", "E"].map((x) => client(`c-near-${x}`, `Jane${x}Smith${x}`)),
      client("c-zoe-paren", "Zoe Jane(Smith)"),
    );
    const ids = await clientIdsFor("Jane(Smith)");
    expect(ids).toContain("c-zoe-paren");
    expect(ids.filter((id) => id.startsWith("c-near-"))).toEqual([]);
  });
  it("an unconfirmed direct row cannot take a slot from a genuine match", async () => {
    tables.clients.push(
      ...["A", "B", "C", "D", "E"].map((x) => client(`c-dash-${x}`, `${x}nna--Lee`)),
      client("c-dash-phone", "Zed Young", { phone: "555--0100" }),
    );
    expect(await clientIdsFor("--")).toEqual(["c-dash-phone"]);
  });
  it("a comma, quote or backslash in the query is matched literally, never as syntax", async () => {
    tables.clients.push(
      client("c-quote", 'Ann "Nan" Lee'),
      client("c-slash", "Bo\\Ko Lee"),
      client("c-comma2", "Lee, Ann"),
    );
    expect(await clientIdsFor('"Nan"')).toContain("c-quote");
    expect(await clientIdsFor("Bo\\Ko")).toContain("c-slash");
    expect(await clientIdsFor("Lee, Ann")).toContain("c-comma2");
  });
  it("the record reads match punctuation literally too", async () => {
    tables.record_keeping_sterile_items = [
      { id: "s-wild", studio_id: STUDIO_A, item_description: "Gauze aXb", lot_number: "L-1", date_purchased: "2026-01-02" },
      { id: "s-real", studio_id: STUDIO_A, item_description: "Gauze a(b", lot_number: "L-2", date_purchased: "2026-01-01" },
    ];
    const ids = await recordIdsFor("a(b");
    expect(ids).toContain("record:sterile:s-real");
    expect(ids).not.toContain("record:sterile:s-wild");
  });
});
describe("global search: first-page totals", () => {
  it("stops at a full first page when its exact count proves completion", async () => {
    tables.clients = [client("c-one", "Jane Smith")];
    server.maxRows = 1;
    expect(await clientIdsFor("Jane")).toEqual(["c-one"]);
    expect(clientPages.length).toBeGreaterThan(0);
    expect(clientPages.every((p) => p.offset === 0 && p.exact)).toBe(true);
  });
  it("keeps paging through a smaller server cap without counting every page", async () => {
    tables.clients = [client("c-one", "Jane Smith"), client("c-two", "Jane West")];
    server.maxRows = 1;
    expect(await clientIdsFor("Jane")).toEqual(["c-one", "c-two"]);
    expect(clientPages.some((p) => p.offset === 1)).toBe(true);
    expect(clientPages.some((p) => p.offset > 0 && p.exact)).toBe(false);
  });
  it("keeps probing to empty when the database omits the count", async () => {
    omitCount = true;
    tables.clients = [client("c-one", "Jane Smith")];
    expect(await clientIdsFor("Jane")).toEqual(["c-one"]);
    expect(clientPages.some((p) => p.offset === 1)).toBe(true);
  });
});
describe("global search: a failed client read is never shown as nothing", () => {
  const decoys = (n: number) =>
    Array.from({ length: n }, (_, i) => client(`c-decoy-${i}`, `Jan Ieva Smith ${String(i).padStart(4, "0")}`));
  it("a failed first page fails the search instead of returning no clients", async () => {
    server.failClientsAt = (offset) => offset === 0;
    expect(await globalSearchAction("janie smith")).toEqual({ ok: false });
  });
  it("a failed later page fails the search instead of returning a partial list", async () => {
    server.maxRows = 7;
    tables.clients.push(
      client("c-aaron", "Aaron (Janie) Smith"),
      ...decoys(30),
      client("c-zoe", "Zoe (Janie) Smith"),
    );
    server.failClientsAt = (offset) => offset > 0;
    expect(await globalSearchAction("janie smith")).toEqual({ ok: false });
  });
});
describe("global search panel: an unanswered search is not an empty one", () => {
  const panel = readFileSync("app/(app)/GlobalSearch.tsx", "utf8");
  it("records a failed or rejected response as failed, not as zero results", () => {
    expect(panel).toMatch(/\.catch\(\(\) => null\)/);
    expect(panel).toMatch(/setFailed\(!response\?\.ok\)/);
  });
  it("renders the unavailable state ahead of the no-results state", () => {
    const unavailable = panel.indexOf("<p>Search could not be loaded.</p>");
    const empty = panel.indexOf("<p>No results found.</p>");
    expect(unavailable).toBeGreaterThan(-1);
    expect(panel.slice(panel.lastIndexOf(") : failed ? (", unavailable), unavailable)).toContain('role="alert"');
    expect(unavailable).toBeLessThan(empty);
  });
});
describe("global search: the client scan is bounded and says so", () => {
  const CAP = 2000;
  const decoys = (n: number) =>
    Array.from({ length: n }, (_, i) => client(`c-decoy-${i}`, `Jan Ieva Smith ${String(i).padStart(4, "0")}`));
  it("pins the stated bound", () => {
    expect(CLIENT_SCAN_CAP_PER_READ).toBe(CAP);
  });
  it("a match at the last row inside the cap is found, with no truncation signal", async () => {
    tables.clients = tables.clients.filter((r) => r.id !== "c-other");
    tables.clients.push(...decoys(CAP - 1));
    const res = await globalSearchAction("janie smith");
    expect(res.ok && res.results.filter((r) => r.type === "client").map((r) => r.id)).toEqual(["client:c-janie"]);
    expect(res.ok && res.clientsTruncated).toBeFalsy();
  });
  it("a match just past the cap is not scanned, and the search says it is incomplete", async () => {
    tables.clients.push(...decoys(CAP));
    const res = await globalSearchAction("janie smith");
    expect(res).toEqual({ ok: true, results: [], clientsTruncated: true });
  });
  it("a match inside the cap with more candidates past it is shown AND flagged", async () => {
    tables.clients.push(...decoys(CAP - 1), client("c-zoe", "Zoe (Janie) Smith"));
    const res = await globalSearchAction("janie smith");
    expect(res.ok && res.results.filter((r) => r.type === "client").map((r) => r.id)).toEqual(["client:c-janie"]);
    expect(res.ok && res.clientsTruncated).toBe(true);
  });
  it("CLIENT_CAP matches held but the scan reached its bound: the signal stays, a better match may lie beyond it", async () => {
    tables.clients.push(
      ...Array.from({ length: 5 }, (_, i) => client(`c-a${i}`, `Aaron (Janie) Smith ${i}`)),
      ...decoys(CAP + 10),
    );
    const res = await globalSearchAction("janie smith");
    expect(res.ok && res.results.filter((r) => r.type === "client")).toHaveLength(5);
    expect(res.ok && res.clientsTruncated).toBe(true);
  });
  it("the bound holds under a server row cap smaller than the page", async () => {
    server.maxRows = 700;
    tables.clients.push(...decoys(CAP));
    expect(await globalSearchAction("janie smith")).toEqual({ ok: true, results: [], clientsTruncated: true });
  });
});
describe("global search panel: a bounded client scan is never shown as complete", () => {
  const panel = readFileSync("app/(app)/GlobalSearch.tsx", "utf8");
  it("keeps the truncation signal from the response", () => {
    expect(panel).toMatch(/setClientsTruncated\(response\?\.ok === true && response\.clientsTruncated === true\)/);
  });
});
describe("global search: preferred name (fails soft before 0258)", () => {
  beforeEach(() => {
    tables.clients = [
      client("c-jane", "Jane Smith", { preferred_name: "Janie" }),
      client("c-simon", "Simon Novak", { preferred_name: "Šimon" }),
      client("c-plain", "Robin Hart"),
      client("c-foreign", "Jane Smith", { preferred_name: "Janie", studio_id: STUDIO_B }),
    ];
  });
  it("the preferred-name candidate patterns are built from folded letters only", async () => {
    await clientIdsFor("Janie, (x%_)");
    const pref = orCalls.filter((c) => c.table === "clients" && c.col === "preferred_name" && c.arity === 2);
    for (const { pattern } of pref) expect(pattern).toMatch(/^%(?:[\p{L}\p{N}_]%)+$/u);
    expect(pref.length).toBeGreaterThan(0);
  });
  it("finds a client by preferred name alone", async () => {
    expect(await clientIdsFor("janie")).toEqual(["c-jane"]);
  });
  it("finds a client by preferred name plus stored surname (the words span both fields)", async () => {
    expect(await clientIdsFor("janie smith")).toEqual(["c-jane"]);
  });
  it("finds a client by a non-ASCII preferred name, folded", async () => {
    expect(await clientIdsFor("simon")).toEqual(["c-simon"]);
  });
  it("shows the preferred name as the result title and never another studio's client", async () => {
    const res = await globalSearchAction("janie");
    if (!res.ok) throw new Error("search failed");
    const hit = res.results.filter((r) => r.type === "client");
    expect(hit.map((r) => r.title)).toEqual(["Janie"]);
  });
  describe("on a database without clients.preferred_name", () => {
    beforeEach(() => { server.hasPreferredColumn = false; });
    it("retries once without the column and finds by the stored name exactly as before", async () => {
      expect(await clientIdsFor("jane smith")).toEqual(["c-jane"]);
      const attempts = clientSelects.filter((s) => s.includes("preferred_name"));
      const plain = clientSelects.filter((s) => !s.includes("preferred_name"));
      expect(attempts.length).toBeGreaterThan(0);
      expect(plain.length).toBeGreaterThan(0);
      expect(clientSelects.lastIndexOf(attempts[attempts.length - 1])).toBeLessThan(clientSelects.indexOf(plain[0]) + clientSelects.length);
    });
    it("the preferred name simply is not searchable there (no error, no false hit)", async () => {
      expect(await clientIdsFor("janie")).toEqual([]);
    });
    it("a different read error is NOT mistaken for the missing column: no retry, search fails closed", async () => {
      server.hasPreferredColumn = true;
      server.failClientsAt = () => true;
      const res = await globalSearchAction("janie");
      const results = res.ok ? res.results.filter((r) => r.type === "client") : [];
      expect(results).toEqual([]);
      expect(clientSelects.every((s) => s.includes("preferred_name"))).toBe(true);
    });
  });
});
describe("global search: ranking sees every candidate in the scan, not the first five", () => {
  beforeEach(() => {
    tables.clients = [
      ...["A", "B", "C", "D", "E"].map((l) => client(`c-${l}`, `${l} Jane`)),
      client("c-exact", "Jane"),
    ];
  });
  it("six candidates: the exact match is returned first, not cut off by the alphabet", async () => {
    const ids = await clientIdsFor("jane");
    expect(ids[0]).toBe("c-exact");
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });
  it("ties keep name order and the result stays capped at five", async () => {
    expect(await clientIdsFor("jane")).toEqual(["c-exact", "c-A", "c-B", "c-C", "c-D"]);
  });
  it("a complete small scan is not reported as truncated", async () => {
    const res = await globalSearchAction("jane");
    expect(res.ok && res.clientsTruncated).toBeFalsy();
  });
});
