import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>, failing: "" as string, missing: "", cap: 1000, reads: [] as Array<{ table: string; columns?: string; filters: unknown[][] }>,
  dismissals: { ok: true, rows: [], capped: false } as unknown, dismissalReads: 0,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => { throw new Error("the test passes its own client"); } }));
vi.mock("@/lib/dashboard/attention-dismissal-store", () => ({ loadMyDismissals: async () => (h.dismissalReads++, h.dismissals) }));
const { loadDuplicates, readPair } = await import("@/lib/clients/duplicate-review-read");
const { pairKey } = await import("@/lib/clients/duplicate-review");

const db = {
  from: (table: string) => {
    let rows = [...(h.tables[table] ?? [])];
    const filters: unknown[][] = [];
    const read: { table: string; columns?: string; filters: unknown[][] } = { table, filters };
    h.reads.push(read);
    const keep = (name: string, k: string, v: unknown, test: (r: Row) => boolean) => (filters.push([name, k, v]), (rows = rows.filter(test)), q);
    const settle = (from: number, to: number) => (h.missing && read.columns?.includes(h.missing) ? { data: null, error: { code: "42703", message: `column clients.${h.missing} does not exist` } } : h.failing === table ? { data: null, error: { code: "XX000" } } : { data: rows.slice(from, Math.min(to + 1, from + h.cap)), error: null });
    const q = {
      select: (columns: string) => ((read.columns = columns), q),
      eq: (k: string, v: unknown) => keep("eq", k, v, (r) => r[k] === v),
      neq: (k: string, v: unknown) => keep("neq", k, v, (r) => r[k] !== v),
      is: (k: string, v: unknown) => keep("is", k, v, (r) => (r[k] ?? null) === v),
      in: (k: string, v: unknown[]) => keep("in", k, v, (r) => v.includes(r[k])),
      gt: (k: string, v: string) => keep("gt", k, v, (r) => String(r[k]) > v),
      gte: (k: string, v: string) => keep("gte", k, v, (r) => String(r[k]) >= v),
      lt: (k: string, v: string) => keep("lt", k, v, (r) => String(r[k]) < v),
      lte: (k: string, v: string) => keep("lte", k, v, (r) => String(r[k]) <= v),
      order: (k: string, o: { ascending: boolean }) => ((rows = [...rows].sort((a, b) => String(a[k]).localeCompare(String(b[k])) * (o.ascending ? 1 : -1))), q),
      range: async (from: number, to: number) => settle(from, to),
      then: (done: (v: unknown) => unknown) => Promise.resolve(settle(0, 999)).then(done),
    };
    return q;
  },
} as never;

const C = (n: number) => `0b0e6c1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const client = (n: number, over: Row = {}): Row => ({ id: C(n), studio_id: "studio-1", name: `Person ${n}`, preferred_name: null, phone: null, sms_phone: null, email: null, date_of_birth: null, created_at: "2026-01-01T00:00:00Z", archived_at: null, awaiting_first_booking: false, ...over });
const phone = { phone: "4165550100", sms_phone: "+14165550100" };
const NOW = new Date("2026-12-22T15:00:00Z");
const load = (over: Partial<{ show: "review" | "separate"; page: number }> = {}, role = "owner") => loadDuplicates({ role }, "studio-1", { show: "review", page: 1, ...over }, NOW, db);
async function view(...args: Parameters<typeof load>) {
  const read = await load(...args);
  if (read.access !== "granted" || !read.ok) throw new Error("not loaded");
  return read.view;
}

beforeEach(() => {
  vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "true");
  Object.assign(h, { tables: { clients: [client(1, phone), client(2, phone)], sessions: [], appointments: [] }, failing: "", missing: "", cap: 1000, reads: [], dismissals: { ok: true, rows: [], capped: false }, dismissalReads: 0 });
});

describe("loadDuplicates", () => {
  it("refuses anyone but the owner before any read", async () => {
    for (const role of ["practitioner", "receptionist", ""]) expect(await load({}, role)).toEqual({ access: "refused" });
    expect(h.reads).toEqual([]);
    expect(h.dismissalReads).toBe(0);
  });
  it("compares only this studio's current clients", async () => {
    h.tables.clients!.push(client(3, { ...phone, studio_id: "studio-2" }), client(4, { ...phone, archived_at: "2026-05-01" }), client(5, { ...phone, awaiting_first_booking: true }));
    expect((await view()).pairs.map((p) => [p.a.id, p.b.id])).toEqual([[C(1), C(2)]]);
    for (const r of h.reads) expect(r.filters).toContainEqual(["eq", "studio_id", "studio-1"]);
  });
  it("lists a first visit booked with another client's email, which nothing else would match", async () => {
    h.tables.clients = [client(1, { email: "ana@example.com" }), client(2, { pending_email: "ana@example.com", first_visit_isolated_at: "2026-12-20", first_visit_match_client_id: C(1), first_visit_linked_client_id: null })];
    expect((await view()).pairs).toMatchObject([{ a: { id: C(1) }, b: { id: C(2) }, signals: ["email"] }]);
    for (const column of ["pending_email", "first_visit_isolated_at", "first_visit_match_client_id", "first_visit_linked_client_id"]) expect(h.reads[0]!.columns).toContain(column);
    h.tables.clients[0]!.archived_at = "2026-12-21";
    expect((await view()).pairs).toEqual([]);
  });
  it("still finds the other pairs on a database without the first-visit columns, or without preferred names", async () => {
    for (const missing of ["pending_email", "first_visit_match_client_id", "preferred_name"]) {
      h.missing = missing;
      expect((await view()).pairs).toHaveLength(1);
      expect(await readPair(db, "studio-1", C(1), C(2))).toMatchObject({ ok: true, pair: { signals: ["phone"] } });
    }
  });
  it("finds a pair split across two blocks of clients", async () => {
    h.cap = 1;
    h.tables.clients = [client(1, phone), client(2), client(3, phone)];
    expect((await view()).pairs).toHaveLength(1);
  });
  it("shows an error, never an empty list, when clients cannot be read", async () => {
    h.failing = "clients";
    expect(await load()).toEqual({ access: "granted", ok: false });
  });
  it("says a visit is unknown when visits cannot be read", async () => {
    h.failing = "appointments";
    expect(await view()).toMatchObject({ lastVisits: null, nextVisits: null, counts: { review: 1 } });
  });
  it("shows the last and next visit of each side", async () => {
    h.tables.appointments = [
      { id: "x", studio_id: "studio-1", client_id: C(1), status: "completed", starts_at: "2026-11-01T15:00:00.000Z" },
      { id: "y", studio_id: "studio-1", client_id: C(2), status: "confirmed", starts_at: "2027-01-05T15:00:00.000Z" },
    ];
    const v = await view();
    expect([...v.lastVisits!]).toEqual([[C(1), "2026-11-01T15:00:00.000Z"]]);
    expect([...v.nextVisits!]).toEqual([[C(2), "2027-01-05T15:00:00.000Z"]]);
  });
  it("moves a remembered pair to Kept separate", async () => {
    h.dismissals = { ok: true, capped: true, rows: [{ itemKey: pairKey(C(1), C(2)), instanceToken: "phone" }] };
    expect(await view()).toMatchObject({ pairs: [], counts: { review: 0, separate: 1 }, rememberedCapped: true });
    expect((await view({ show: "separate" })).pairs).toHaveLength(1);
  });
  it("shows every pair when the remembered ones cannot be read, and never reads them with the switch off", async () => {
    h.dismissals = { ok: false };
    expect(await view({ show: "separate" })).toMatchObject({ show: "review", remembering: "unavailable", counts: { review: 1 } });
    vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "1");
    h.dismissalReads = 0;
    expect(await view()).toMatchObject({ remembering: "off", counts: { review: 1 } });
    expect(h.dismissalReads).toBe(0);
  });
  it("shows ten pairs at a time and clamps the page", async () => {
    h.tables.clients = Array.from({ length: 24 }, (_, i) => client(i + 1, { phone: "x", sms_phone: `+1416555${String(1000 + (i >> 1))}` }));
    expect((await view()).pairs).toHaveLength(10);
    expect(await view({ page: 9 })).toMatchObject({ page: 2, pageCount: 2, pairs: [{}, {}] });
  });
});

describe("readPair", () => {
  it("does not see another studio's client", async () => {
    h.tables.clients!.push(client(3, { ...phone, studio_id: "studio-2" }));
    expect(await readPair(db, "studio-1", C(1), C(3))).toEqual({ ok: true, pair: null });
    expect(await readPair(db, "studio-1", C(2), C(1))).toMatchObject({ ok: true, pair: { a: { id: C(1) }, signals: ["phone"] } });
  });
});
