import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Rows = Record<string, Array<Record<string, unknown>>>;
const db = vi.hoisted(() => ({ rows: {} as Rows, errors: new Set<string>(), apptReads: 0 }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => (globalThis as { __olClient?: unknown }).__olClient }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => (((globalThis as { __olClient?: unknown }).__olClient = {
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }),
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

describe("totals agree with Client Statements", () => {
  const doc = async (ids: string[]) => {
    const { createClient } = await import("@/lib/supabase/server");
    const { readMoneyForAppointments } = await import("@/lib/finance/statement-money-read");
    const { assembleClientInputs } = await import("@/lib/finance/statement-document-assemble");
    const { buildStatementDocument } = await import("@/lib/finance/statement-document");
    const money = await readMoneyForAppointments((await createClient()) as never, "s1", ids);
    if (!money.ok) throw new Error("money read failed");
    const rows = db.rows.appointments.filter((a) => ids.includes(String(a.id)));
    const { visits, feeItems } = assembleClientInputs({
      ...money, studioCurrency: "cad", timezone: "America/Toronto", nowIso: NOW.toISOString(),
      appointments: rows.map((a) => ({ id: String(a.id), clientId: "c1", startsAt: String(a.ends_at), status: "completed", practitionerId: null, serviceId: "svc", durationMinutes: 60 })),
      serviceNames: new Map([["svc", "Facial"]]), practitionerNames: new Map(),
    });
    const built = buildStatementDocument({ studioId: "s1", identity: { studioName: "Synthetic" } as never, client: { id: "c1", name: "Client c1" }, scope: { kind: "full_history" }, currency: "cad", preparedOn: "2026-11-04", visits, feeItems });
    if (!built.ok) throw new Error(built.error);
    return built.document;
  };
  const owing = () => {
    db.rows.appointments = [appt("a1", "c1", "2026-10-01T15:00:00Z"), appt("a2", "c1", "2026-10-02T15:00:00Z")];
    db.rows.sessions = [session("a1"), session("a2")];
    db.rows.appointment_settlements = [{ id: "st1", appointment_id: "a1", method: "still_owes", amount_cents: 0, quoted_amount_cents: 8000, currency: "cad" }];
    db.rows.visit_bills = [{ appointment_id: "a2", total_cents: 11300, currency: "cad" }];
    db.rows.visit_external_payments = [{ id: "x1", appointment_id: "a2", method: "paid_cash", amount_cents: 4000, currency: "cad", state: "confirmed" }];
  };

  it("shows the same balance as the client's statement for a visit marked still owing and a part-paid bill", async () => {
    owing();
    const r = await loadOutstandingBalances(base);
    if (!r.ok) throw new Error("load failed");
    expect(r.clients[0].visits.map((v) => [v.outstandingCents, v.atCurrentPrice])).toEqual([[8000, false], [7300, false]]);
    expect((await doc(["a1", "a2"])).balanceDue).toEqual({ kind: "established", cents: r.clients[0].totals[0].cents });
  });

  it("marks a visit with no recorded fee as today's price, which a statement does not count as a balance", async () => {
    owing();
    db.rows.appointments.push(appt("a3", "c1", "2026-10-03T15:00:00Z"));
    const r = await loadOutstandingBalances(base);
    if (!r.ok) throw new Error("load failed");
    expect(r.clients[0].visits.find((v) => v.appointmentId === "a3")).toMatchObject({ outstandingCents: 10000, atCurrentPrice: true });
    expect((await doc(["a1", "a2", "a3"])).balanceDue).toEqual({ kind: "not_established", because: "unknown_visits" });
  });
});

describe("the list in the accountant export", () => {
  const who = (role = "owner") => ({ practitioner: { id: "p", role }, studio: { id: "s1", timezone: "America/Toronto", name: "Synthetic" } });
  const read = async (role?: string) => (await import("@/lib/practice-finance/outstanding-part")).readOutstandingPart(who(role), NOW);
  afterEach(() => vi.unstubAllEnvs());

  it("is left out with its reason while the switch is off, or when a read fails", async () => {
    vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "false");
    expect(await read()).toEqual({ status: "not_available", reason: "Outstanding balances are not turned on for this studio yet." });
    expect(db.apptReads).toBe(0);
    vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
    db.errors.add("appointments");
    expect(await read()).toMatchObject({ status: "not_available", reason: expect.stringMatching(/couldn't be read/) });
  });

  it("carries every balance once, oldest first, with the studio's local date and no client name", async () => {
    vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
    db.rows.appointments = [appt("a1", "c1", "2026-11-02T02:00:00Z"), appt("a2", "c2", "2026-10-05T15:00:00Z"), appt("a3", "c2", "2026-10-06T15:00:00Z")];
    db.rows.sessions = ["a1", "a2", "a3"].map(session);
    db.rows.payment_charge_attempts = [{ id: "p1", created_at: "2026-10-06T15:00:00Z", session_id: "ss-a3", status: "pending_stripe", amount_cents: 10000, refund_status: null, refund_amount_cents: null, stripe_refund_status: null, currency: "cad" }];
    const part = await read();
    expect(part).toEqual({
      status: "included",
      unverifiedVisits: 1,
      rows: [
        { visitDate: "2026-10-05", balanceCents: 10000, currency: "cad", ageDays: 30, atCurrentPrice: true, totalCents: 10000, partPaid: null },
        { visitDate: "2026-11-01", balanceCents: 10000, currency: "cad", ageDays: 3, atCurrentPrice: true, totalCents: 10000, partPaid: null },
      ],
    });
    expect(JSON.stringify(part)).not.toMatch(/Client c/);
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
    for (const forbidden of ["outstanding-balance", "tax/engine", "visit-payments-core", "billed-visits", "appointment_settlements", "payment_charge_attempts"]) {
      expect(src).not.toContain(forbidden);
    }
  });
});
