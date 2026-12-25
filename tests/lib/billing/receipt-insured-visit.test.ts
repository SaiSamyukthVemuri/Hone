import { beforeEach, describe, expect, it, vi } from "vitest";

const S = vi.hoisted(() => ({ snapshot: {} as Record<string, unknown>, covered: false, error: null as unknown, asked: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async () => ({ data: [{ result: "issued", receipt_number: 7, snapshot: S.snapshot, current_state: "current", refunds: [] }], error: null }) }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async (name: string, args: unknown) => { S.asked.push([name, args]); return { data: S.error ? null : [{ covered: S.covered, copay_cents: null }], error: S.error }; } }) }));

import { issueReceipts } from "@/lib/billing/receipt-number-issue";

const VISIT = "22222222-2222-4222-8222-222222222222", PAID = "44444444-4444-4444-8444-444444444444";
const snapshot = (over: Record<string, unknown> = {}) => ({
  v: "1", source: "visit_external_payment", method: "paid_cash", currency: "usd", amount_paid_cents: 2000, waived_cents: null, paid_at: "2027-01-15T19:00:00Z", tax_scope: "visit_bill",
  bill: { id: "b", total_cents: 17000, earlier_paid_cents: 3000 }, subtotal_cents: null, tax_cents: null, tax_date: null, tax_registration: null, tax_lines: [], appointment_id: VISIT,
  appointment_starts_at: "2027-01-15T17:00:00Z", service_name: "Sample", client_id: "c", client_name: "Uma Sample", client_preferred_name: null, studio: { name: "Sample Studio", timezone: "America/Toronto" }, ...over,
});
const insured = async () => [...(await issueReceipts("s1", [{ source: "visit_external_payment", id: PAID }]))!.values()][0].snapshot!.insured;

beforeEach(() => { Object.assign(S, { snapshot: snapshot(), covered: false, error: null, asked: [] }); vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("whether an issued receipt may name a balance", () => {
  it("asks about the visit's insurance, and marks the receipt of an insured one", async () => {
    expect(await insured()).toBeUndefined();
    expect(S.asked).toEqual([["insurance_visit_copay", { p_studio_id: "s1", p_appointment_id: VISIT }]]);
    S.covered = true;
    expect(await insured()).toBe(true);
  });
  it("treats insurance that cannot be read as insured, and a database without insurance as not", async () => {
    S.error = { code: "57014" };
    expect(await insured()).toBe(true);
    S.error = { code: "PGRST202" };
    expect(await insured()).toBeUndefined();
  });
  it("asks for a part waiver, and not for a receipt that names no balance", async () => {
    S.covered = true;
    S.snapshot = snapshot({ source: "settlement", method: "waived", amount_paid_cents: 0, waived_cents: 5000, fee_cents: 20000, bill: null });
    expect(await insured()).toBe(true);
    S.asked = [];
    for (const over of [{ bill: null }, { bill: { id: "b", total_cents: 2000 } }, { method: "waived", waived_cents: 5000, fee_cents: 5000, bill: null }]) { S.snapshot = snapshot(over); expect(await insured()).toBeUndefined(); }
    expect(S.asked).toEqual([]);
  });
});
