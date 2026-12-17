import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
type Result = { data: unknown; error: unknown };
type Call = { table: string; method: string; args: unknown[] };
function recording(results: Record<string, Result | Result[]>) {
  const calls: Call[] = [];
  const served: Record<string, number> = {};
  const client = {
    from: (table: string) => {
      calls.push({ table, method: "from", args: [table] });
      const n = (served[table] = (served[table] ?? 0) + 1) - 1;
      const r = results[table];
      const res = Array.isArray(r) ? r[Math.min(n, r.length - 1)] : r;
      const chain: unknown = new Proxy(() => undefined, {
        get: (_x, prop) => {
          if (prop === "then") return (ok: (v: unknown) => void) => ok(res ?? { data: [], error: null });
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
const toronto = { id: STUDIO, timezone: "America/Toronto" };
const LINE = { sale_kind: "settlement", sale_id: "set-1", label: "HST", rate_milli_pct: 13000, tax_date: "2026-03-02", taxable_cents: 8000, tax_cents: 1040 };
const healthy = (): Record<string, Result | Result[]> => ({
  sale_tax_lines: ok([LINE]),
  appointment_settlements: ok([{ id: "set-1", appointment_id: "a1", superseded_at: null }]),
  payment_refunds: ok([]),
  appointments: ok([{ id: "a1", client_id: "c1", service_id: "s1" }]),
  clients: ok([{ id: "c1", name: "Ada Lovelace", preferred_name: "Ada" }]),
  services: ok([{ id: "s1", name: "Electrolysis" }]),
});
const load = async (role: string, client: SupabaseClient, from = "2026-03-01", to = "2026-03-31") => {
  const { loadQuickbooksSalesTax } = await import("@/lib/finance/quickbooks-sales-tax-read");
  return loadQuickbooksSalesTax({ role }, toronto, "cad", from, to, client);
};

describe("reading sales tax by sale (F27-01)", () => {
  it("only an owner, with nothing read otherwise", async () => {
    const { client, calls } = recording(healthy());
    expect(await load("practitioner", client)).toEqual({ access: "refused" });
    expect(calls).toEqual([]);
  });
  it("reads the studio's tax lines by tax date and writes one sale row", async () => {
    const { client, calls } = recording(healthy());
    const r = await load("owner", client);
    expect(r).toMatchObject({ access: "granted", ok: true, rows: [{ type: "Sale", localDate: "2026-03-02", clientName: "Ada", serviceName: "Electrolysis", netCents: 8000, taxCents: 1040, grossCents: 9040 }] });
    const lines = calls.filter((c) => c.table === "sale_tax_lines");
    expect(lines).toContainEqual({ table: "sale_tax_lines", method: "eq", args: ["studio_id", STUDIO] });
    expect(lines).toContainEqual({ table: "sale_tax_lines", method: "gte", args: ["tax_date", "2026-03-01"] });
    expect(lines).toContainEqual({ table: "sale_tax_lines", method: "lte", args: ["tax_date", "2026-03-31"] });
    for (const t of ["appointment_settlements", "appointments", "clients", "services", "payment_refunds"]) {
      expect(calls, t).toContainEqual({ table: t, method: "eq", args: ["studio_id", STUDIO] });
    }
  });
  it("a corrected settlement is not a sale in force", async () => {
    const res = healthy();
    res.appointment_settlements = ok([{ id: "set-1", appointment_id: "a1", superseded_at: "2026-03-03T00:00:00Z" }]);
    const { client } = recording(res);
    expect(await load("owner", client)).toMatchObject({ ok: true, rows: [] });
  });
  it("a card sale counts only once it succeeded in live mode", async () => {
    const res = healthy();
    res.sale_tax_lines = ok([{ ...LINE, sale_kind: "charge_attempt", sale_id: "att-1" }]);
    for (const [status, live, n] of [["succeeded", true, 1], ["failed", true, 0], ["succeeded", false, 0]] as const) {
      res.payment_charge_attempts = ok([{ id: "att-1", appointment_id: "a1", status, stripe_livemode: live }]);
      const { client } = recording(res);
      const r = await load("owner", client);
      expect(r.access === "granted" && r.ok ? r.rows.length : -1, `${status} ${live}`).toBe(n);
    }
  });
  it("a refund that reversed tax, confirmed in the range, is read against its visit's sale", async () => {
    const res = healthy();
    res.sale_tax_lines = [ok([]), ok([{ ...LINE, sale_kind: "visit_bill", sale_id: "bill-1", tax_date: "2026-02-20" }])];
    res.appointment_settlements = ok([]);
    res.visit_bills = ok([{ id: "bill-1", appointment_id: "a1" }]);
    res.payment_refunds = ok([{ id: "r1", appointment_id: "a1", attempt_id: null, amount_cents: 4520, reversed_tax_cents: 520, confirmed_at: "2026-03-05T15:00:00Z", stripe_refund_id: null }]);
    const { client, calls } = recording(res);
    const r = await load("owner", client);
    expect(r).toMatchObject({ ok: true, rows: [{ type: "Refund", localDate: "2026-03-05", label: "HST", netCents: -4000, taxCents: -520, grossCents: -4520 }] });
    const refunds = calls.filter((c) => c.table === "payment_refunds");
    expect(refunds).toContainEqual({ table: "payment_refunds", method: "eq", args: ["status", "succeeded"] });
    expect(refunds).toContainEqual({ table: "payment_refunds", method: "gt", args: ["reversed_tax_cents", 0] });
  });
  it("a failed read is read_failed, never a partial file", async () => {
    const res = healthy();
    res.appointments = { data: null, error: { code: "x" } };
    const { client } = recording(res);
    expect(await load("owner", client)).toEqual({ access: "granted", ok: false, reason: "read_failed" });
  });
  it("a bad range is bad_request with nothing read", async () => {
    const { client, calls } = recording(healthy());
    expect(await load("owner", client, "2026-03-31", "2026-03-01")).toEqual({ access: "granted", ok: false, reason: "bad_request" });
    expect(calls).toEqual([]);
  });
});
