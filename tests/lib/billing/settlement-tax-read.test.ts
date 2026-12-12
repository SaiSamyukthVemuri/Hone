import { describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ selects: [] as string[], rows: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = (cols: string) => { h.selects.push(cols); return q; };
      q.eq = () => q;
      q.is = () => q;
      q.in = () => q;
      q.then = (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve({ data: h.rows, error: null });
      return q;
    },
  }),
}));
const { getAppointmentSettlements } = await import("@/lib/billing/appointment-settlement");
const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");

const row = (amount: number, subtotal: number | null) => ({
  id: "s-1", appointment_id: "a-1", method: "paid_cash", amount_cents: amount, quoted_amount_cents: 8000,
  subtotal_cents: subtotal, recorded_at: "2027-01-15T18:00:00Z", supersedes_id: null,
});

describe("0446: the settlement read carries the pre-tax amount so the state compares like for like", () => {
  it("reads subtotal_cents and maps it", async () => {
    h.rows = [row(7500, 6818)];
    const out = await getAppointmentSettlements("st-1", ["a-1"], true);
    expect(h.selects.at(-1)).toContain("subtotal_cents");
    expect(out.ok && out.byAppointmentId.get("a-1")?.subtotalCents).toBe(6818);
  });
  it("$75.00 collected on an $80.00 visit at 10% reads as part paid", async () => {
    h.rows = [row(7500, 6818)];
    const out = await getAppointmentSettlements("st-1", ["a-1"], true);
    if (!out.ok) throw new Error("read failed");
    expect(settlementDisplayState(out.byAppointmentId.get("a-1")!)).toBe("settled_cash_part");
  });
  it("exactly $88.00 collected reads as paid in cash", async () => {
    h.rows = [row(8800, 8000)];
    const out = await getAppointmentSettlements("st-1", ["a-1"], true);
    if (!out.ok) throw new Error("read failed");
    expect(settlementDisplayState(out.byAppointmentId.get("a-1")!)).toBe("settled_cash");
  });
  it("an untaxed settlement still compares the amount", async () => {
    h.rows = [row(7500, null)];
    const out = await getAppointmentSettlements("st-1", ["a-1"], true);
    if (!out.ok) throw new Error("read failed");
    expect(settlementDisplayState(out.byAppointmentId.get("a-1")!)).toBe("settled_cash_part");
  });
});
