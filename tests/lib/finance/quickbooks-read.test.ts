import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
type Result = { data: unknown; error: unknown };
type Call = { table: string; method: string; args: unknown[] };
function recording(results: Record<string, Result>) {
  const calls: Call[] = [];
  const client = {
    from: (table: string) => {
      calls.push({ table, method: "from", args: [table] });
      const chain: unknown = new Proxy(() => undefined, {
        get: (_x, prop) => {
          if (prop === "then") return (res: (v: unknown) => void) => res(results[table] ?? { data: [], error: null });
          return (...args: unknown[]) => {
            calls.push({ table, method: String(prop), args });
            return chain;
          };
        },
      });
      return chain;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}
const ok = (data: unknown): Result => ({ data, error: null });
const STUDIO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "11111111-1111-4111-8111-111111111111";
const APPT = "00000000-0000-4000-8000-000000000001";
const toronto = { id: STUDIO, timezone: "America/Toronto" };
const healthy = (): Record<string, Result> => ({
  appointments: ok([{ id: APPT, client_id: CLIENT, starts_at: "2026-03-01T05:30:00+00:00", status: "completed", practitioner_id: null, service_id: "s1", duration_minutes: 30 }]),
  appointment_settlements: ok([{ id: "set-1", appointment_id: APPT, method: "paid_cash", amount_cents: 4500, currency: "usd", quoted_amount_cents: 4500 }]),
  clients: ok([{ id: CLIENT, name: "Ada Lovelace", preferred_name: "Ada" }]),
  services: ok([{ id: "s1", name: "Electrolysis" }]),
});
const load = async (role: string, client: SupabaseClient, from: unknown = "2026-03-01", to: unknown = "2026-03-31", currency: string | null = "usd", studio = toronto) => {
  const { loadQuickbooksExport } = await import("@/lib/finance/quickbooks-read");
  return loadQuickbooksExport({ role }, studio, currency, from as string, to as string, client);
};

describe("authorization", () => {
  it("every non-owner role is refused before any query", async () => {
    for (const role of ["practitioner", "assistant", "receptionist", "admin", "", "OWNER"]) {
      const { client, calls } = recording(healthy());
      expect(await load(role, client), role).toEqual({ access: "refused" });
      expect(calls, role).toEqual([]);
    }
  });
  it("a bad range or an unknown currency is refused before any query", async () => {
    const a = recording(healthy());
    expect(await load("owner", a.client, "2026-03-31", "2026-03-01")).toEqual({ access: "granted", ok: false, reason: "bad_request" });
    const b = recording(healthy());
    expect(await load("owner", b.client, "2026-03-01", "2026-03-31", null)).toEqual({ access: "granted", ok: false, reason: "currency_unknown" });
    expect([...a.calls, ...b.calls]).toEqual([]);
  });
  it("every table read is scoped to the caller's own studio", async () => {
    const { client, calls } = recording(healthy());
    const r = await load("owner", client);
    expect(r).toMatchObject({ access: "granted", ok: true });
    const tables = [...new Set(calls.map((c) => c.table))];
    expect(tables).toEqual(expect.arrayContaining(["appointments", "appointment_settlements", "payment_charge_attempts", "payment_refunds", "visit_external_payments", "clients", "services"]));
    const queries: Call[][] = [];
    for (const c of calls) {
      if (c.method === "from") queries.push([c]);
      else queries[queries.length - 1]?.push(c);
    }
    expect(queries.length).toBeGreaterThanOrEqual(tables.length);
    for (const q of queries) {
      const scoped = q.some((c) => c.method === "eq" && c.args[0] === "studio_id" && c.args[1] === STUDIO);
      expect(scoped, `${q[0].table}: ${q.map((c) => c.method).join(".")}`).toBe(true);
    }
    const clientCols = calls.filter((c) => c.table === "clients" && c.method === "select").map((c) => c.args[0]);
    expect(clientCols).toEqual(["id, name, preferred_name"]);
  });
});

describe("the range is in the studio's time zone", () => {
  it("Toronto March runs from local midnight on the 1st (EST, UTC-5) to local midnight on 1 April (EDT, UTC-4)", async () => {
    const { client, calls } = recording(healthy());
    await load("owner", client);
    const filter = (m: string) => calls.find((c) => c.table === "appointments" && c.method === m)?.args;
    expect(filter("gte")).toEqual(["starts_at", "2026-03-01T05:00:00.000Z"]);
    expect(filter("lt")).toEqual(["starts_at", "2026-04-01T04:00:00.000Z"]);
  });
  it("a single day in Los Angeles is that local day only", async () => {
    const { client, calls } = recording(healthy());
    await load("owner", client, "2026-07-04", "2026-07-04", "usd", { id: STUDIO, timezone: "America/Los_Angeles" });
    const filter = (m: string) => calls.find((c) => c.table === "appointments" && c.method === m)?.args;
    expect(filter("gte")).toEqual(["starts_at", "2026-07-04T07:00:00.000Z"]);
    expect(filter("lt")).toEqual(["starts_at", "2026-07-05T07:00:00.000Z"]);
  });
  it("each row is dated by the visit's LOCAL day: 00:30 Toronto on 1 March is 1 March, not 28 February", async () => {
    const r = await load("owner", recording(healthy()).client);
    if (!(r.access === "granted" && r.ok)) throw new Error("read failed");
    expect(r.rows).toEqual([{ localDate: "2026-03-01", type: "Payment", cents: 4500, clientName: "Ada", serviceName: "Electrolysis", method: "cash", reference: "set-1" }]);
  });
});

describe("references", () => {
  it("a fully refunded card payment keeps the PaymentIntent on its payment row and the Stripe refund id on its refund row", async () => {
    const attempt = {
      id: "att-1", charge_reason: "session_payment", status: "succeeded", amount_cents: 8000, currency: "usd",
      refund_status: "succeeded", refund_amount_cents: 8000, stripe_refund_status: "succeeded", stripe_refund_id: "re_full",
      stripe_charge_refund_event_id: "evt_full", stripe_livemode: true, appointment_id: APPT, session_id: null, visit_bill_id: null, stripe_payment_intent_id: "pi_full",
    };
    const r = await load("owner", recording({ ...healthy(), appointment_settlements: ok([]), payment_charge_attempts: ok([attempt]) }).client);
    if (!(r.access === "granted" && r.ok)) throw new Error("read failed");
    expect(r.rows.map((x) => [x.type, x.cents, x.method, x.reference])).toEqual([
      ["Payment", 8000, "card", "pi_full"],
      ["Refund", -8000, "card", "re_full"],
    ]);
  });
});

describe("failures are not files", () => {
  it("a failed read is read_failed and an over-large range is too_many_appointments", async () => {
    const { client } = recording({ ...healthy(), appointment_settlements: { data: null, error: { message: "boom" } } });
    expect(await load("owner", client)).toEqual({ access: "granted", ok: false, reason: "read_failed" });
    const big = recording({ ...healthy(), appointments: ok(Array.from({ length: 500 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, client_id: CLIENT, starts_at: "2026-03-02T15:00:00+00:00", status: "completed", practitioner_id: null, service_id: null, duration_minutes: 30 }))) });
    expect(await load("owner", big.client)).toEqual({ access: "granted", ok: false, reason: "too_many_appointments" });
  });
});

describe("PD-P17-02: the transaction-date export reads money by when it was recorded", () => {
  const NOV_APPT = "00000000-0000-4000-8000-0000000000aa";
  const money = (): Record<string, Result> => ({
    appointments: ok([{ id: NOV_APPT, client_id: CLIENT, starts_at: "2026-11-20T15:00:00+00:00", status: "completed", practitioner_id: null, service_id: "s1", duration_minutes: 60 }]),
    visit_external_payments: ok([{ id: "ext-1", appointment_id: NOV_APPT, method: "paid_cash", amount_cents: 10000, currency: "usd", state: "confirmed", recorded_at: "2026-11-20T16:05:00+00:00", confirmed_at: "2026-11-20T16:05:00+00:00" }]),
    payment_refunds: ok([{ id: "rf-1", stripe_refund_id: null, external_payment_id: "ext-1", appointment_id: NOV_APPT, attempt_id: null, amount_cents: 3000, currency: "usd", status: "succeeded", legacy: false, kind: "payment_reversal", requested_at: "2026-12-16T03:00:00+00:00", confirmed_at: "2026-12-16T03:00:00+00:00" }]),
    clients: ok([{ id: CLIENT, name: "Ada Lovelace", preferred_name: "Ada" }]),
    services: ok([{ id: "s1", name: "Electrolysis" }]),
  });
  const loadBasis = async (client: SupabaseClient, from: string, to: string, dateBasis?: "visit" | "transaction") => {
    const { loadQuickbooksExport } = await import("@/lib/finance/quickbooks-read");
    const fn = loadQuickbooksExport as unknown as (...a: unknown[]) => ReturnType<typeof loadQuickbooksExport>;
    return fn({ role: "owner" }, toronto, "usd", from, to, client, dateBasis ? { dateBasis } : undefined);
  };
  const rowsOf = (r: Awaited<ReturnType<typeof loadBasis>>) => {
    if (!(r.access === "granted" && r.ok)) throw new Error(JSON.stringify(r));
    return r.rows.map((x) => [x.localDate, x.type, x.cents]);
  };
  it("December by transaction date holds the refund on the local day it was recorded, and no payment", async () => {
    expect(rowsOf(await loadBasis(recording(money()).client, "2026-12-01", "2026-12-31", "transaction"))).toEqual([["2026-12-15", "Refund", -3000]]);
  });
  it("November by transaction date holds the payment only", async () => {
    expect(rowsOf(await loadBasis(recording(money()).client, "2026-11-01", "2026-11-30", "transaction"))).toEqual([["2026-11-20", "Payment", 10000]]);
  });
  it("it finds the visit through the money's own timestamps, not the appointment date", async () => {
    const { client, calls } = recording(money());
    await loadBasis(client, "2026-12-01", "2026-12-31", "transaction");
    expect(calls.some((c) => c.table === "appointments" && c.method === "gte" && c.args[0] === "starts_at")).toBe(false);
    const ors = calls.filter((c) => c.method === "or").map((c) => `${c.table} ${String(c.args[0])}`);
    expect(ors.some((s) => s.startsWith("payment_refunds") && s.includes("confirmed_at.gte.\"2026-12-01T05:00:00.000Z\""))).toBe(true);
    expect(ors.some((s) => s.startsWith("visit_external_payments") && s.includes("confirmed_at"))).toBe(true);
  });
  it("without a basis, or with the visit basis, the export is the visit-date one", async () => {
    expect(rowsOf(await loadBasis(recording(money()).client, "2026-11-01", "2026-11-30"))).toEqual([["2026-11-20", "Payment", 10000], ["2026-11-20", "Refund", -3000]]);
    expect(rowsOf(await loadBasis(recording(money()).client, "2026-11-01", "2026-11-30", "visit"))).toEqual([["2026-11-20", "Payment", 10000], ["2026-11-20", "Refund", -3000]]);
  });
});

describe("PD-P17-02: a refund is dated when it was confirmed, not when it was asked for", () => {
  it("requested 30 Nov, confirmed 2 Dec: the refund is in December by transaction date", async () => {
    const NOV_APPT = "00000000-0000-4000-8000-0000000000bb";
    const data: Record<string, Result> = {
      appointments: ok([{ id: NOV_APPT, client_id: CLIENT, starts_at: "2026-11-20T15:00:00+00:00", status: "completed", practitioner_id: null, service_id: "s1", duration_minutes: 60 }]),
      visit_external_payments: ok([{ id: "ext-2", appointment_id: NOV_APPT, method: "paid_cash", amount_cents: 10000, currency: "usd", state: "confirmed", recorded_at: "2026-11-20T16:05:00+00:00", confirmed_at: "2026-11-20T16:05:00+00:00" }]),
      payment_refunds: ok([{ id: "rf-2", stripe_refund_id: null, external_payment_id: "ext-2", appointment_id: NOV_APPT, attempt_id: null, amount_cents: 3000, currency: "usd", status: "succeeded", legacy: false, kind: "payment_reversal", requested_at: "2026-11-30T18:00:00+00:00", confirmed_at: "2026-12-02T18:00:00+00:00" }]),
      clients: ok([{ id: CLIENT, name: "Ada Lovelace", preferred_name: "Ada" }]),
      services: ok([{ id: "s1", name: "Electrolysis" }]),
    };
    const { loadQuickbooksExport } = await import("@/lib/finance/quickbooks-read");
    const r = await loadQuickbooksExport({ role: "owner" }, toronto, "usd", "2026-12-01", "2026-12-31", recording(data).client, { dateBasis: "transaction" });
    if (!(r.access === "granted" && r.ok)) throw new Error(JSON.stringify(r));
    expect(r.rows.map((x) => [x.localDate, x.type, x.cents])).toEqual([["2026-12-02", "Refund", -3000]]);
  });
});

describe("PD-P17-02: every read on the transaction-date path is scoped to the caller's studio", () => {
  it("the money discovery reads, the appointment read and the money reads all filter on studio_id", async () => {
    const { client, calls } = recording({ ...healthy(), appointment_settlements: ok([{ id: "set-1", appointment_id: APPT, method: "paid_cash", amount_cents: 4500, currency: "usd", quoted_amount_cents: 4500, recorded_at: "2026-03-01T06:00:00+00:00" }]) });
    const { loadQuickbooksExport } = await import("@/lib/finance/quickbooks-read");
    const r = await loadQuickbooksExport({ role: "owner" }, toronto, "usd", "2026-03-01", "2026-03-31", client, { dateBasis: "transaction" });
    expect(r).toMatchObject({ access: "granted", ok: true });
    const queries: Call[][] = [];
    for (const c of calls) {
      if (c.method === "from") queries.push([c]);
      else queries[queries.length - 1]?.push(c);
    }
    expect(queries.filter((q) => q.some((c) => c.method === "or")).map((q) => q[0].table).sort()).toEqual(["appointment_settlements", "payment_charge_attempts", "payment_refunds", "visit_external_payments"]);
    for (const q of queries) {
      const scoped = q.some((c) => c.method === "eq" && c.args[0] === "studio_id" && c.args[1] === STUDIO);
      expect(scoped, `${q[0].table}: ${q.map((c) => c.method).join(".")}`).toBe(true);
    }
  });
  it("a card payment is dated by when it was charged", async () => {
    const attempt = {
      id: "att-9", charge_reason: "session_payment", status: "succeeded", amount_cents: 6000, currency: "usd",
      refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null,
      stripe_charge_refund_event_id: null, stripe_livemode: true, appointment_id: APPT, session_id: null, visit_bill_id: null, stripe_payment_intent_id: "pi_9",
      created_at: "2026-02-27T15:00:00+00:00", charged_at: "2026-03-02T15:00:00+00:00", refunded_at: null,
    };
    const { loadQuickbooksExport } = await import("@/lib/finance/quickbooks-read");
    const r = await loadQuickbooksExport({ role: "owner" }, toronto, "usd", "2026-03-01", "2026-03-31", recording({ ...healthy(), appointment_settlements: ok([]), payment_charge_attempts: ok([attempt]) }).client, { dateBasis: "transaction" });
    if (!(r.access === "granted" && r.ok)) throw new Error(JSON.stringify(r));
    expect(r.rows.map((x) => [x.localDate, x.type, x.cents])).toEqual([["2026-03-02", "Payment", 6000]]);
  });
});
