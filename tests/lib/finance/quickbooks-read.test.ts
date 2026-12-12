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
