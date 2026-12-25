import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  results: {} as Record<string, Record<string, unknown>>,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  scheduled: [] as Array<() => Promise<void>>,
  afterThrows: false,
  issueThrows: false,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/insurance/visit-copay", () => ({ visitCopay: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (work: () => Promise<void>) => { if (h.afterThrows) throw new Error("no request"); h.scheduled.push(work); } }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/billing/prepared-charge-expiry", () => ({ expireStalePreparedCharges: async () => undefined }));
vi.mock("@/lib/billing/payment-partial-refund", () => ({ refundCardPaymentPartial: vi.fn() }));
vi.mock("@/lib/billing/session-payment-eligibility", () => ({ getSessionPaymentEligibility: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", role: "owner", active: true }, studio: { id: "studio", timezone: "America/Toronto" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.calls.push({ fn, args });
      if (fn === "issue_payment_receipt" && h.issueThrows) throw new Error("receipt store down");
      return { data: h.results[fn] ? [h.results[fn]] : null, error: null };
    },
    from: () => { throw new Error("ledger not read in this test"); },
  }),
}));

const { recordAppointmentSettlementAction, supersedeAppointmentSettlementAction } = await import("@/app/(app)/appointment-settlement-actions");
const { confirmTransferAction, recordExternalPaymentAction } = await import("@/app/(app)/visit-payment-actions");

const APPT = "11111111-1111-4111-8111-111111111111";
const PAYMENT = "22222222-2222-4222-8222-222222222222";
const form = (over: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ appointment_id: APPT, ...over })) f.set(k, v);
  return f;
};
const settle = (method: string, cents = "5000") => recordAppointmentSettlementAction(form({ method, amount_cents: cents }));
const external = (method: string) => recordExternalPaymentAction(form({ method, amount_dollars: "50.00", submission_id: PAYMENT }));
const issued = () => h.calls.filter((c) => c.fn === "issue_payment_receipt").map((c) => [c.args.p_source, c.args.p_payment_id]);
const runAfter = async () => { for (const work of h.scheduled.splice(0)) await work(); };

beforeEach(() => {
  h.calls = [];
  h.scheduled = [];
  h.afterThrows = false;
  h.issueThrows = false;
  h.results = {
    record_appointment_settlement: { result: "recorded", settlement_id: PAYMENT },
    supersede_appointment_settlement: { result: "corrected", settlement_id: PAYMENT },
    record_visit_external_payment: { result: "recorded", payment_id: PAYMENT, state: "confirmed" },
    confirm_visit_external_payment: { result: "confirmed", payment_id: PAYMENT },
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a receipt is frozen when the money is recorded or confirmed", () => {
  it.each(["paid_cash", "paid_e_transfer", "paid_other_external"])("a recorded %s outcome, after the payment has answered", async (method) => {
    expect((await settle(method)).ok).toBe(true);
    expect(issued()).toEqual([]);
    await runAfter();
    expect(issued()).toEqual([["settlement", PAYMENT]]);
  });
  it("the money received for a visit marked still owing", async () => {
    expect((await supersedeAppointmentSettlementAction(form({ settlement_id: APPT, method: "paid_cash", amount_cents: "5000", reason: "Paid" }))).ok).toBe(true);
    await runAfter();
    expect(issued()).toEqual([["settlement", PAYMENT]]);
  });
  it("cash on a split bill at once, and a transfer only when it is confirmed", async () => {
    await external("paid_cash");
    await runAfter();
    expect(issued()).toEqual([["visit_external_payment", PAYMENT]]);
    h.calls = [];
    h.results.record_visit_external_payment = { result: "recorded", payment_id: PAYMENT, state: "pending_confirmation" };
    await external("paid_e_transfer");
    await runAfter();
    expect(issued()).toEqual([]);
    await confirmTransferAction(form({ payment_id: PAYMENT }));
    await runAfter();
    expect(issued()).toEqual([["visit_external_payment", PAYMENT]]);
  });
  it("nothing when no money was received or the record was refused or repeated", async () => {
    await settle("still_owes");
    await settle("paid_cash", "0");
    h.results.record_appointment_settlement = { result: "already_settled", settlement_id: PAYMENT };
    await settle("paid_cash");
    h.results.record_visit_external_payment = { result: "exceeds_balance" };
    await external("paid_cash");
    await runAfter();
    expect(issued()).toEqual([]);
  });
});

describe("a receipt failure never reaches the payment", () => {
  it("a throwing receipt store leaves the recorded payment as recorded", async () => {
    h.issueThrows = true;
    expect(await settle("paid_cash")).toMatchObject({ ok: true, code: "recorded", settlementId: PAYMENT });
    await expect(runAfter()).resolves.toBeUndefined();
  });
  it("a scheduler that refuses leaves the recorded payment as recorded", async () => {
    h.afterThrows = true;
    expect(await settle("paid_cash")).toMatchObject({ ok: true, code: "recorded", settlementId: PAYMENT });
    expect((await external("paid_cash")).code).toBe("recorded");
  });
});
