import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Rows = Record<string, Array<Record<string, unknown>>>;
const db = vi.hoisted(() => ({ rows: {} as Rows, errors: new Set<string>(), apptReads: 0 }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => (globalThis as { __olClient?: unknown }).__olClient }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => (((globalThis as { __olClient?: unknown }).__olClient = {
    from(table: string) {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let limit = Infinity;
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "not", "gte", "in"]) b[m] = () => b;
      b.lte = (col: string, v: string) => (filters.push((r) => String(r[col]) <= v), b);
      b.lt = (col: string, v: string) => (filters.push((r) => String(r[col]) < v), b);
      b.or = (expr: string) => {
        const m = /^(\w+)\.lt\."([^"]+)",and\(\1\.eq\."\2",(\w+)\.lt\."([^"]+)"\)$/.exec(expr);
        if (!m) throw new Error(`unexpected or filter: ${expr}`);
        const [, col, v, tie, tv] = m;
        filters.push((r) => String(r[col]) < v || (String(r[col]) === v && String(r[tie]) < tv));
        return b;
      };
      b.order = () => b;
      b.limit = (n: number) => ((limit = n), b);
      b.then = (res: (v: unknown) => unknown) => {
        if (table === "appointments") db.apptReads += 1;
        if (db.errors.has(table)) return Promise.resolve({ data: null, error: { code: "XX000" } }).then(res);
        let rows = (db.rows[table] ?? []).filter((r) => filters.every((f) => f(r)));
        if (table === "appointments") {
          rows = [...rows].sort((x, y) => String(y.ends_at).localeCompare(String(x.ends_at)) || String(y.id).localeCompare(String(x.id)));
        }
        return Promise.resolve({ data: rows.slice(0, limit), error: null }).then(res);
      };
      return b;
    },
  }))),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: vi.fn(async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } })),
}));

const { loadOutstandingBalances, pageOf, OUTSTANDING_PAGE_SIZE } = await import("@/lib/billing/outstanding-list");

const NOW = new Date("2026-11-04T12:00:00Z");
const base = { studioId: "s1", studioTimezone: "America/Toronto", viewerIsOwner: true, now: NOW };
const appt = (id: string, client: string, endsAt: string) => ({
  id, client_id: client, service_id: "svc", duration_minutes: 60, ends_at: endsAt, status: "completed",
  clients: { name: `Client ${client}`, preferred_name: null },
});
const session = (apptId: string) => ({ id: `ss-${apptId}`, appointment_id: apptId, deleted_at: null, price_paid_cents: null });

beforeEach(() => {
  db.errors.clear();
  db.apptReads = 0;
  db.rows = {
    appointments: [],
    sessions: [],
    payment_charge_attempts: [],
    manual_fee_charge_attempts: [],
    appointment_settlements: [],
    services: [{ id: "svc", name: "Facial", price_cents: 10000 }],
    client_pricing: [],
  };
});

describe("one list of outstanding client balances", () => {
  it("groups a client's owed visits into one row with their total, largest balance first", async () => {
    db.rows.appointments = [
      appt("a1", "c1", "2026-10-01T15:00:00Z"),
      appt("a2", "c1", "2026-10-20T15:00:00Z"),
      appt("a3", "c2", "2026-10-25T15:00:00Z"),
    ];
    db.rows.sessions = ["a1", "a2", "a3"].map(session);
    db.rows.appointment_settlements = [{ id: "st3", appointment_id: "a3", method: "paid_cash", amount_cents: 2500, quoted_amount_cents: 10000 }];
    const r = await loadOutstandingBalances(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.clients.map((c) => [c.clientId, c.totals])).toEqual([
      ["c1", [{ currency: "cad", cents: 20000 }]],
      ["c2", [{ currency: "cad", cents: 7500 }]],
    ]);
    expect(r.clients[0].oldestEndsAt).toBe("2026-10-01T15:00:00Z");
    expect(r.clients[0].visits.map((v) => v.appointmentId)).toEqual(["a1", "a2"]);
    expect(r.unverifiable).toEqual([]);
  });

  it("leaves out a visit that is paid", async () => {
    db.rows.appointments = [appt("a1", "c1", "2026-10-01T15:00:00Z")];
    db.rows.sessions = [session("a1")];
    db.rows.appointment_settlements = [{ id: "st1", appointment_id: "a1", method: "paid_cash", amount_cents: 10000, quoted_amount_cents: 10000 }];
    expect(await loadOutstandingBalances(base)).toMatchObject({ ok: true, clients: [], unverifiable: [] });
  });

  it("lists a visit whose amount Hone cannot verify separately, and never adds it to a total", async () => {
    db.rows.appointments = [appt("a1", "c1", "2026-10-01T15:00:00Z"), appt("a2", "c1", "2026-10-02T15:00:00Z")];
    db.rows.sessions = [session("a1"), session("a2")];
    db.rows.payment_charge_attempts = [{ id: "p1", created_at: "2026-10-02T15:00:00Z", session_id: "ss-a2", status: "pending_stripe", amount_cents: 10000, refund_status: null, refund_amount_cents: null, stripe_refund_status: null, currency: "cad" }];
    const r = await loadOutstandingBalances(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.clients).toHaveLength(1);
    expect(r.clients[0].totals).toEqual([{ currency: "cad", cents: 10000 }]);
    expect(r.unverifiable.map((u) => u.appointmentId)).toEqual(["a2"]);
  });

  it("has no 200-row cap: 250 owed visits are all listed", async () => {
    db.rows.appointments = Array.from({ length: 250 }, (_, i) => appt(`a${i}`, `c${i}`, `2026-10-01T${String(10 + (i % 10)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00Z`));
    db.rows.sessions = db.rows.appointments.map((a) => session(String(a.id)));
    const r = await loadOutstandingBalances(base);
    expect(r.ok && r.clients.length).toBe(250);
  });

  it("reads past the first batch of finished visits, and says when it reached its scan limit", async () => {
    const day = (i: number) => new Date(Date.parse("2026-10-30T15:00:00Z") - i * 3_600_000).toISOString();
    db.rows.appointments = Array.from({ length: 700 }, (_, i) => appt(`a${i}`, `c${i % 7}`, day(i)));
    db.rows.sessions = db.rows.appointments.map((a) => session(String(a.id)));
    const all = await loadOutstandingBalances(base);
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    expect(db.apptReads).toBeGreaterThan(1);
    expect(all.scanned).toBe(700);
    expect(all.scanComplete).toBe(true);
    expect(all.clients.reduce((n, c) => n + c.visits.length, 0)).toBe(700);
    const capped = await loadOutstandingBalances({ ...base, scanLimit: 600 });
    expect(capped).toMatchObject({ ok: true, scanned: 600, scanComplete: false });
  });

  it("keeps reading when a whole batch shares one end time, so tied and older visits are not skipped", async () => {
    const tied = "2026-10-30T15:00:00Z";
    const ids = Array.from({ length: 650 }, (_, i) => `a${String(i).padStart(4, "0")}`);
    db.rows.appointments = [...ids.map((id, i) => appt(id, `c${i % 7}`, tied)), appt("older", "c-old", "2026-10-29T15:00:00Z")];
    db.rows.sessions = db.rows.appointments.map((a) => session(String(a.id)));
    const r = await loadOutstandingBalances(base);
    expect(r).toMatchObject({ ok: true, scanned: 651, scanComplete: true });
    if (!r.ok) return;
    expect(r.clients.reduce((n, c) => n + c.visits.length, 0)).toBe(651);
    expect(r.clients.some((c) => c.clientId === "c-old")).toBe(true);
  });

  it("is owner only, and fails closed on a read error", async () => {
    expect(await loadOutstandingBalances({ ...base, viewerIsOwner: false })).toEqual({ ok: false });
    db.rows.appointments = [appt("a1", "c1", "2026-10-01T15:00:00Z")];
    db.rows.sessions = [session("a1")];
    db.errors.add("appointment_settlements");
    expect(await loadOutstandingBalances(base)).toEqual({ ok: false });
  });
});

describe("pages of clients", () => {
  it("cuts the client rows into pages and clamps an out-of-range page", () => {
    const rows = Array.from({ length: OUTSTANDING_PAGE_SIZE + 3 }, (_, i) => i);
    expect(pageOf(rows, 1)).toEqual({ rows: rows.slice(0, OUTSTANDING_PAGE_SIZE), page: 1, pages: 2 });
    expect(pageOf(rows, 2).rows).toEqual(rows.slice(OUTSTANDING_PAGE_SIZE));
    expect(pageOf(rows, 9).page).toBe(2);
    expect(pageOf([], 3)).toEqual({ rows: [], page: 1, pages: 1 });
  });
});

describe("no second copy of the money logic", () => {
  const src = readFileSync(join(process.cwd(), "lib/billing/outstanding-list.ts"), "utf8");
  it("evaluates balances only through the dashboard's shared evaluator", () => {
    expect(src).toMatch(/from "@\/lib\/dashboard\/unpaid-attention"/);
    expect(src).toContain("evaluateFinishedVisits(");
    for (const forbidden of ["outstanding-balance", "visit-payments-core", "billed-visits", "appointment_settlements", "payment_charge_attempts"]) {
      expect(src).not.toContain(forbidden);
    }
  });
});
