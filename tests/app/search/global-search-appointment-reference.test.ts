import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseOrFilter } from "./helpers/postgrest-or";
import { emailBookingReference } from "@/lib/email/booking-reference";
type Row = Record<string, unknown>;
type QueryRecord = {
  table: string;
  select: string;
  eq: Array<[string, unknown]>;
  gt: Array<[string, string]>;
  is: Array<[string, unknown]>;
  neq: Array<[string, unknown]>;
  ilike: Array<[string, string]>;
  or: string[];
  in: Array<[string, readonly unknown[]]>;
  order: Array<[string, boolean]>;
  limit: number | null;
};
const tables: Record<string, Row[]> = {};
const queries: QueryRecord[] = [];
const onRead = vi.fn<(q: QueryRecord, rows: Row[]) => Promise<void> | void>();
const fault: { when: ((q: QueryRecord) => boolean) | null; failed: number } = {
  when: null,
  failed: 0,
};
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
  return new RegExp(`^${out}$`, "i");
}
function matchesIlike(value: unknown, pattern: string): boolean {
  return typeof value === "string" && likeToRegExp(pattern).test(value);
}
function resolvePath(row: Row, path: string): { found: boolean; value: unknown } {
  const segments = path.split(".");
  let current: unknown = row;
  for (const segment of segments) {
    if (Array.isArray(current)) current = current[0];
    if (current == null || typeof current !== "object") return { found: false, value: undefined };
    if (!(segment in (current as Record<string, unknown>))) {
      return { found: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
}
function builder(table: string, select: string) {
  const record: QueryRecord = {
    table,
    select,
    eq: [],
    gt: [],
    is: [],
    neq: [],
    ilike: [],
    or: [],
    in: [],
    order: [],
    limit: null,
  };
  queries.push(record);
  const predicates: Array<(r: Row) => boolean> = [];
  let rangeWindow: [number, number] | null = null;
  const chain = {
    eq(col: string, val: unknown) {
      record.eq.push([col, val]);
      predicates.push((r) => r[col] === val);
      return chain;
    },
    gt(col: string, val: string) {
      record.gt.push([col, val]);
      predicates.push((r) => String(r[col]) > val);
      return chain;
    },
    is(col: string, val: unknown) {
      record.is.push([col, val]);
      predicates.push((r) => {
        const { found, value } = resolvePath(r, col);
        if (!found) return false;
        return (value ?? null) === val;
      });
      return chain;
    },
    neq(col: string, val: unknown) {
      record.neq.push([col, val]);
      predicates.push((r) => {
        const { found, value } = resolvePath(r, col);
        if (!found) return false;
        return value !== val;
      });
      return chain;
    },
    ilike(col: string, pattern: string) {
      record.ilike.push([col, pattern]);
      predicates.push((r) => matchesIlike(r[col], pattern));
      return chain;
    },
    or(expr: string) {
      record.or.push(expr);
      const clauses = parseOrFilter(expr).map((c) => {
        if (c.op !== "ilike") {
          throw new Error(`fake supabase: unsupported .or operator ${c.op}`);
        }
        return c;
      });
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
        return Promise.resolve({ data: null, error: { message: "fake read failure" } }).then(
          resolve as never,
        );
      }
      let rows = (tables[table] ?? []).filter((r) => predicates.every((p) => p(r)));
      for (const [col, ascending] of [...record.order].reverse()) {
        rows = [...rows].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          if (av === bv) return 0;
          return (av < bv ? -1 : 1) * (ascending ? 1 : -1);
        });
      }
      if (rangeWindow) rows = rows.slice(rangeWindow[0], rangeWindow[1] + 1);
      if (record.limit != null) rows = rows.slice(0, record.limit);
      return Promise.resolve(onRead(record, rows)).then(() => resolve({ data: rows, error: null }));
    },
  };
  return chain;
}
const fakeSupabase = {
  from(table: string) {
    return { select: (cols: string) => builder(table, cols) };
  },
};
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
vi.mock("@/lib/search/appointment-reference", async (orig) => ({
  ...(await orig<typeof import("@/lib/search/appointment-reference")>()),
  REFERENCE_SCAN_PAGE: 2,
  REFERENCE_SCAN_CAP: 4,
}));
vi.mock("@/lib/email/booking-reference", async (orig) => {
  const actual = await orig<typeof import("@/lib/email/booking-reference")>();
  return { ...actual, emailBookingReference: (id: string) => (id.startsWith("dup-") ? "DUPDUP" : actual.emailBookingReference(id)) };
});
import { globalSearchAction } from "@/app/(app)/global-search-actions";
function appt(id: string, studio: string, over: Record<string, unknown> = {}) {
  return {
    id, studio_id: studio, status: "confirmed", starts_at: "2026-11-25T18:00:00Z",
    client: { name: `Client ${id}` }, service: { name: "Facial" }, ...over,
  };
}
const idsOf = (r: Awaited<ReturnType<typeof globalSearchAction>>) =>
  r.ok ? r.results.filter((x) => x.type === "appointment").map((x) => x.id) : [];
beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(tables)) delete tables[key];
  queries.length = 0;
  onRead.mockReset();
  fault.when = null;
  fault.failed = 0;
  for (const t of ["session_blocks", "session_block_areas", "clients", "sessions", "record_keeping_sterile_items", "record_keeping_disinfectants", "services", "appointments"]) tables[t] = [];
  createClientSpy.mockResolvedValue(fakeSupabase);
  getCurrentPractitionerWithStudio.mockResolvedValue({ practitioner: { role: "practitioner" }, studio: { id: STUDIO_A } });
  getSessionBlockAreasByBlockIds.mockResolvedValue(new Map());
});
describe("service appointment search", () => {
  beforeEach(() => {
    tables.services = [
      { id: "svc-a", name: "Facial", studio_id: STUDIO_A },
      { id: "svc-b", name: "Facial", studio_id: STUDIO_B },
    ];
    tables.clients = [
      { id: "c-a", name: "Facial Client", studio_id: STUDIO_A, archived_at: null },
    ];
    tables.appointments = [
      appt("both", STUDIO_A, { client_id: "c-a", service_id: "svc-a" }),
      appt("service", STUDIO_A, { service_id: "svc-a" }),
      appt("other", STUDIO_B, { service_id: "svc-a" }),
    ];
  });

  it("starts the service lookup with notes and both appointment lookups together", async () => {
    let releaseNotes!: () => void;
    let releaseClients!: () => void;
    const notes = new Promise<void>((done) => { releaseNotes = done; });
    const clients = new Promise<void>((done) => { releaseClients = done; });
    const started = (table: string, column?: string) => onRead.mock.calls.some(
      ([q]) => q.table === table && (!column || q.in.some(([key]) => key === column)),
    );
    onRead.mockImplementation((q) => {
      if (q.table === "sessions") return notes;
      if (q.table === "appointments" && q.in.some(([key]) => key === "client_id")) return clients;
    });
    const search = globalSearchAction("Facial");
    try {
      await vi.waitFor(() => expect(started("sessions")).toBe(true));
      expect(started("services")).toBe(true);
      releaseNotes();
      await vi.waitFor(() => expect(started("appointments", "client_id")).toBe(true));
      expect(started("appointments", "service_id")).toBe(true);
    } finally {
      releaseNotes();
      releaseClients();
    }
    expect(idsOf(await search)).toEqual(["appointment:both", "appointment:service"]);
    const serviceReads = queries.filter((q) => q.table === "services");
    expect(serviceReads).toHaveLength(1);
    expect(serviceReads[0].eq).toContainEqual(["studio_id", STUDIO_A]);
    const detail = queries.filter((q) => q.in.some(([key]) => key === "service_id"));
    expect(detail).toHaveLength(1);
    expect(detail[0].eq).toContainEqual(["studio_id", STUDIO_A]);
    expect(detail[0].in).toEqual([["service_id", ["svc-a"]]]);
  });

  it("does not look up appointments by service if no service matches", async () => {
    tables.services = [];
    expect(idsOf(await globalSearchAction("Facial"))).toEqual(["appointment:both"]);
    expect(queries.some((q) => q.in.some(([key]) => key === "service_id"))).toBe(false);
  });

  it.each(["services", "service_id"])("refuses partial results when %s fails", async (step) => {
    fault.when = (q) => q.table === step || q.in.some(([key]) => key === step);
    expect(await globalSearchAction("Facial")).toEqual({ ok: false });
    expect(fault.failed).toBe(1);
  });

  it("does not start reads without an authorized studio", async () => {
    getCurrentPractitionerWithStudio.mockRejectedValueOnce(new Error("unavailable"));
    expect(await globalSearchAction("Facial")).toEqual({ ok: false });
    expect(createClientSpy).not.toHaveBeenCalled();
    expect(queries).toHaveLength(0);
  });
});
describe("appointment reference search", () => {
  it("finds the appointment from the reference as pasted (case, spaces, label), cancelled included, and lists it first", async () => {
    tables.appointments = [appt("a-1", STUDIO_A), appt("a-2", STUDIO_A, { status: "cancelled" }), appt("a-3", STUDIO_A)];
    const ref = emailBookingReference("a-2");
    for (const pasted of [ref, ref.toLowerCase(), `  ${ref}  `, `#${ref}`, `Ref ${ref.toLowerCase()}`, `reference: ${ref}`]) {
      const r = await globalSearchAction(pasted);
      expect(r.ok).toBe(true);
      expect(idsOf(r), pasted).toEqual(["appointment:a-2"]);
      if (r.ok) {
        const hit = r.results[0];
        expect(hit.href).toBe("/calendar/a-2");
        expect(hit.badge).toBe("cancelled");
      }
    }
  });
  it("never returns another studio's appointment, and every appointment read is scoped to the caller's studio", async () => {
    tables.appointments = [appt("b-1", STUDIO_B), appt("a-1", STUDIO_A)];
    const r = await globalSearchAction(emailBookingReference("b-1"));
    expect(idsOf(r)).toEqual([]);
    const reads = queries.filter((q) => q.table === "appointments");
    expect(reads.length).toBeGreaterThan(0);
    for (const q of reads) expect(q.eq).toContainEqual(["studio_id", STUDIO_A]);
  });
  it("an unknown reference is an empty, successful answer, not an error and not another appointment", async () => {
    tables.appointments = [appt("a-1", STUDIO_A)];
    const r = await globalSearchAction("ZZZZZZ");
    expect(r.ok).toBe(true);
    expect(idsOf(r)).toEqual([]);
  });
  it("ordinary text does not start a reference scan", async () => {
    tables.appointments = [appt("a-1", STUDIO_A)];
    for (const q of ["Ada", "Lovelace", "5 minutes", "a1b2c3d4"]) await globalSearchAction(q);
    expect(queries.filter((x) => x.table === "appointments" && x.select === "id")).toEqual([]);
  });
  it("an ambiguous reference lists every match and opens none by itself", async () => {
    tables.appointments = [appt("dup-1", STUDIO_A), appt("dup-2", STUDIO_A, { starts_at: "2026-11-26T18:00:00Z" }), appt("a-1", STUDIO_A)];
    const r = await globalSearchAction("dupdup");
    expect(idsOf(r).sort()).toEqual(["appointment:dup-1", "appointment:dup-2"]);
  });
  it("a failed read is a failed search, never 'no match'", async () => {
    tables.appointments = [appt("a-1", STUDIO_A)];
    fault.when = (q) => q.table === "appointments" && q.select === "id";
    expect(await globalSearchAction(emailBookingReference("a-1"))).toEqual({ ok: false });
    expect(fault.failed).toBeGreaterThan(0);
  });
  it("stopping at the scan bound without a match says so; a match inside the bound does not", async () => {
    tables.appointments = ["a-1", "a-2", "a-3", "a-4", "a-5", "a-6"].map((id) => appt(id, STUDIO_A));
    const beyond = await globalSearchAction(emailBookingReference("a-6"));
    expect(beyond.ok && beyond.referenceTruncated === true).toBe(true);
    expect(idsOf(beyond)).toEqual([]);
    const inside = await globalSearchAction(emailBookingReference("a-1"));
    expect(idsOf(inside)).toEqual(["appointment:a-1"]);
    tables.appointments = tables.appointments.slice(0, 4);
    const exact = await globalSearchAction("ZZZZZZ");
    expect(exact.ok && exact.referenceTruncated).toBeFalsy();
  });
});
describe("appointment reference search: pinned defences", () => {
  it("continues after short pages and probes past the last scanned id without matching the probe", async () => {
    tables.appointments = [
      appt("a", STUDIO_A),
      appt("dup-1", STUDIO_A),
      appt("c", STUDIO_A),
      appt("dup-2", STUDIO_A, { starts_at: "2026-11-26T18:00:00Z" }),
      appt("dup-3", STUDIO_A),
    ];
    onRead.mockImplementation((q, rows) => {
      if (q.table === "appointments" && q.select === "id") rows.splice(1);
    });
    const r = await globalSearchAction("DUPDUP");
    expect(idsOf(r)).toEqual(["appointment:dup-2", "appointment:dup-1"]);
    expect(r.ok && r.referenceTruncated).toBe(true);
    const scans = queries.filter((q) => q.table === "appointments" && q.select === "id");
    expect(scans.map((q) => q.gt)).toEqual([
      [], [["id", "a"]], [["id", "c"]], [["id", "dup-1"]], [["id", "dup-2"]],
    ]);
    expect(scans.map((q) => q.limit)).toEqual([2, 2, 2, 1, 1]);
    for (const q of scans) {
      expect(q.order).toEqual([["id", true]]);
      expect(q.eq).toContainEqual(["studio_id", STUDIO_A]);
    }
  });
  it("does not match the probe when only the first page was clipped", async () => {
    tables.appointments = ["a", "b", "c", "d", "dup-5"].map((id) => appt(id, STUDIO_A));
    onRead.mockImplementation((q, rows) => {
      if (q.table === "appointments" && q.select === "id" && q.gt.length === 0) rows.splice(1);
    });
    const result = await globalSearchAction("DUPDUP");
    expect(idsOf(result)).toEqual([]);
    expect(result.ok && result.referenceTruncated).toBe(true);
    expect(queries.filter(q => q.table === "appointments" && q.select === "id").map(q => q.limit))
      .toEqual([2, 2, 1, 1]);
  });
  it.each(["missing detail", "duplicate detail", "oversize", "repeated probe"])("rejects a %s response", async (mode) => {
    tables.appointments = ["a", "b", "dup-1", "dup-2", "dup-3"].map((id) => appt(id, STUDIO_A));
    onRead.mockImplementation((q, rows) => {
      if (q.table !== "appointments") return;
      if (q.select === "id") {
        if (mode === "oversize" && q.gt.length === 0) rows.push(appt("c", STUDIO_A));
        if (mode === "repeated probe" && q.limit === 1) rows[0] = appt("dup-2", STUDIO_A);
      } else if (q.in.some(([key]) => key === "id")) {
        if (mode === "missing detail") rows.pop();
        if (mode === "duplicate detail") rows[1] = rows[0];
      }
    });
    expect(await globalSearchAction("DUPDUP")).toEqual({ ok: false });
  });
  it.each(["insert", "delete"])("keeps the next match after an earlier %s between pages", async (edit) => {
    tables.appointments = ["b", "c", "dup-1", "dup-2"].map((id) => appt(id, STUDIO_A));
    let edited = false;
    onRead.mockImplementation((q) => {
      if (edited || q.table !== "appointments" || q.select !== "id") return;
      edited = true;
      if (edit === "insert") tables.appointments.push(appt("a", STUDIO_A));
      else tables.appointments.shift();
    });
    const r = await globalSearchAction("DUPDUP");
    expect(idsOf(r).sort()).toEqual(["appointment:dup-1", "appointment:dup-2"]);
    expect(r.ok && r.referenceTruncated).toBeUndefined();
  });
  it("fails if a page repeats the cursor instead of advancing", async () => {
    tables.appointments = ["a", "b", "c"].map((id) => appt(id, STUDIO_A));
    let reads = 0;
    onRead.mockImplementation((q, rows) => {
      if (q.table === "appointments" && q.select === "id" && ++reads === 2) rows[0] = appt("b", STUDIO_A);
    });
    expect(await globalSearchAction(emailBookingReference("a"))).toEqual({ ok: false });
    expect(reads).toBe(2);
  });
  it.each(["later page", "detail"])("discards a match if the %s read fails", async (step) => {
    tables.appointments = ["a", "b", "c"].map((id) => appt(id, STUDIO_A));
    fault.when = (q) => q.table === "appointments" && (step === "later page" ? q.gt.length > 0 : q.select !== "id");
    expect(await globalSearchAction(emailBookingReference("a"))).toEqual({ ok: false });
    expect(fault.failed).toBe(1);
  });
  it("the detail read is scoped to the caller's studio too, not only the id scan", async () => {
    tables.appointments = [appt("a-1", STUDIO_A)];
    await globalSearchAction(emailBookingReference("a-1"));
    const detail = queries.filter((q) => q.table === "appointments" && q.select !== "id");
    expect(detail.length, "the detail read ran").toBeGreaterThan(0);
    for (const q of detail) expect(q.eq).toContainEqual(["studio_id", STUDIO_A]);
    expect(detail.some((q) => q.in.some(([col, ids]) => col === "id" && ids.length === 1 && ids[0] === "a-1"))).toBe(true);
  });
  it("a read error on the probe at the scan bound fails the search instead of reading as 'not truncated'", async () => {
    tables.appointments = ["a-1", "a-2", "a-3", "a-4", "a-5", "a-6"].map((id) => appt(id, STUDIO_A));
    let idReads = 0;
    fault.when = (q) => q.table === "appointments" && q.select === "id" && ++idReads === 3;
    expect(await globalSearchAction("ZZZZZZ")).toEqual({ ok: false });
    expect(fault.failed).toBe(1);
  });
  it("an appointment found by its reference AND by an ordinary match appears once, reference first", async () => {
    tables.clients = [{ id: "c-1", studio_id: STUDIO_A, name: "DUPDUP Doe", email: null, phone: null, archived_at: null }];
    tables.appointments = [
      appt("dup-9", STUDIO_A, { client_id: "c-1", client: { name: "DUPDUP Doe" } }),
      appt("a-1", STUDIO_A, { client_id: "c-1", client: { name: "DUPDUP Doe" }, starts_at: "2026-11-20T18:00:00Z" }),
    ];
    const r = await globalSearchAction("dupdup");
    expect(r.ok).toBe(true);
    const ids = idsOf(r);
    expect(ids.filter((id) => id === "appointment:dup-9")).toHaveLength(1);
    expect(ids[0]).toBe("appointment:dup-9");
    expect(new Set(ids).size, "no appointment is listed twice").toBe(ids.length);
  });
  it("an appointment result has exactly one shape, from the reference path and from the ordinary path", async () => {
    tables.clients = [{ id: "c-1", studio_id: STUDIO_A, name: "Zed Ordinary", email: null, phone: null, archived_at: null }];
    tables.appointments = [appt("a-1", STUDIO_A, { client_id: "c-1", client: { name: "Zed Ordinary" }, status: "confirmed", starts_at: "2026-11-25T18:00:00Z" })];
    const want = {
      id: "appointment:a-1", type: "appointment", title: "Zed Ordinary", subtitle: "Facial",
      href: "/calendar/a-1", date: "2026-11-25", badge: "confirmed",
    };
    const ordinary = await globalSearchAction("Ordinary");
    const viaOrdinary = ordinary.ok ? ordinary.results.find((x) => x.id === "appointment:a-1") : undefined;
    expect(viaOrdinary).toStrictEqual(want);
    const byRef = await globalSearchAction(emailBookingReference("a-1"));
    const viaReference = byRef.ok ? byRef.results.find((x) => x.id === "appointment:a-1") : undefined;
    expect(viaReference).toStrictEqual(want);
  });
  it("guard: the search action builds an appointment result in one place", async () => {
    const src = await import("node:fs").then((fs) => fs.readFileSync("app/(app)/global-search-actions.ts", "utf8"));
    expect(src.match(/type: "appointment"/g) ?? []).toHaveLength(1);
    expect(src.match(/function appointmentResult\(/g) ?? []).toHaveLength(1);
    expect(src).toContain("results.push(appointmentResult(a))");
    expect(src).toContain("rows.map(appointmentResult)");
  });
});
