import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const S = vi.hoisted(() => ({ commandCalls: [] as [string, Record<string, unknown>][] }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false, getStripe: () => { throw new Error("Stripe must not be called"); } }));
vi.mock("@/lib/billing/appointment-settlement", () => ({ resolveAppointmentQuotedAmountCents: vi.fn(), getAppointmentSettlements: vi.fn() }));
vi.mock("@/lib/billing/appointment-payment-state", () => ({ getAppointmentPaymentStates: vi.fn(), isBilledVisit: vi.fn() }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: vi.fn() }));
vi.mock("@/lib/billing/visit-payments", () => ({
  splitPaymentsEnabled: async () => true,
  loadVisitLedger: async () => ({ ok: true, ledger: { bill: null, cards: [], externals: [], refunds: [] } }),
  readRefundRow: async () => null,
  callCommand: async (fn: string, args: Record<string, unknown>) => { S.commandCalls.push([fn, args]); return { result: "created", id: "b1", state: null }; },
}));
vi.mock("@/lib/billing/payment-partial-refund", () => ({ refundCardPaymentPartial: vi.fn() }));
vi.mock("@/lib/billing/session-payment-eligibility", () => ({ getSessionPaymentEligibility: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions", () => ({ executeSessionPaymentChargeAction: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));

import {
  finishVisitAndWaiveFeeAction, recordAppointmentSettlementAction, waiveAppointmentFeeAction,
} from "@/app/(app)/appointment-settlement-actions";
import { startSplitBillAction } from "@/app/(app)/visit-payment-actions";
import { createCheckoutFeeDraft, splitBillFeeFields } from "@/components/checkout-fee-fields";
import { hasMeaningfulAdjustmentReason } from "@/lib/billing/checkout-final-amount";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { resolveAppointmentQuotedAmountCents } from "@/lib/billing/appointment-settlement";

const STUDIO = "0b5f3c1e-7a2d-4c8e-9f10-2a3b4c5d6e7f";
const APPT = "1c6e4d2f-8b3e-4d9f-a021-3b4c5d6e7f80";

const NO_WORDS = [
  "​",
  "⠀",
  "ㅤ",
  ".",
  "-",
  "​.​",
  "™",
  "\u{1F642}",
  "---",
];
const IN_WORDS = [
  "Loyalty discount",
  "値引き",
  "10",
  "Promo ™ client",
  "Courtesy \u{1F468}‍\u{1F469}‍\u{1F467}",
];

let rpc: Mock;
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const split = (reason: string | null, finalDollars = "40.00") => form({
  appointment_id: APPT, reference_fee_cents: "6000",
  ...(finalDollars ? { final_amount_dollars: finalDollars } : {}),
  ...(reason === null ? {} : { adjustment_reason: reason }),
});
const recordCash = (reason: string) => form({
  appointment_id: APPT, method: "paid_cash", amount_cents: "4000", reference_fee_cents: "6000", final_fee_cents: "4000", fee_adjustment_reason: reason,
});
const waiver = (reason: string) => form({
  appointment_id: APPT, amount_cents: "6000", reference_fee_cents: "6000", final_fee_cents: "0", fee_adjustment_reason: reason,
});

beforeEach(() => {
  vi.clearAllMocks();
  S.commandCalls = [];
  (getCurrentPractitionerWithStudio as unknown as Mock).mockResolvedValue({ practitioner: { id: "p1", role: "owner", active: true }, studio: { id: STUDIO, timezone: "UTC" } });
  rpc = vi.fn().mockResolvedValue({ data: [{ result: "recorded", settlement_id: "s1" }], error: null });
  const builder = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { status: "completed" }, error: null }) };
  (createClient as unknown as Mock).mockResolvedValue({ rpc, from: vi.fn().mockReturnValue(builder) });
  (resolveAppointmentQuotedAmountCents as unknown as Mock).mockResolvedValue(6000);
});

describe("QA-P23-01: a changed price needs a reason in words on every checkout path", () => {
  it("the session checkout rule refuses these reasons and accepts reasons in words", () => {
    for (const reason of NO_WORDS) expect(hasMeaningfulAdjustmentReason(reason), JSON.stringify(reason)).toBe(false);
    for (const reason of IN_WORDS) expect(hasMeaningfulAdjustmentReason(reason), JSON.stringify(reason)).toBe(true);
  });

  it.each(NO_WORDS)("the shared fee form refuses reason %j before splitting a bill", (reason) => {
    const draft = { ...createCheckoutFeeDraft(6000), finalFee: "40.00", reason };
    expect(splitBillFeeFields(draft, 6000)).toEqual({ ok: false, message: "Add a reason for the changed fee before splitting this payment." });
  });

  it.each(NO_WORDS)("the split bill action refuses reason %j and makes no bill", async (reason) => {
    expect(await startSplitBillAction(split(reason))).toMatchObject({ ok: false, code: "invalid_input" });
    expect(S.commandCalls).toEqual([]);
  });

  it("the split bill action refuses a changed price with no reason at all", async () => {
    expect(await startSplitBillAction(split(null))).toMatchObject({ ok: false, code: "invalid_input" });
    expect(S.commandCalls).toEqual([]);
  });

  it("the split bill action still opens a bill at the booked price without a reason", async () => {
    await startSplitBillAction(split(null, ""));
    await startSplitBillAction(split(null, "60.00"));
    expect(S.commandCalls.map(([fn, args]) => [fn, args.p_final_cents, args.p_fee_adjustment_reason])).toEqual([
      ["ensure_visit_bill", null, null],
      ["ensure_visit_bill", 6000, null],
    ]);
  });

  it.each(NO_WORDS)("the record payment action refuses reason %j and records nothing", async (reason) => {
    expect(await recordAppointmentSettlementAction(recordCash(reason))).toMatchObject({ ok: false, code: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(NO_WORDS)("the waive fee action refuses reason %j and records nothing", async (reason) => {
    expect(await waiveAppointmentFeeAction(waiver(reason))).toMatchObject({ ok: false, code: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(NO_WORDS)("finish visit and waive refuses reason %j before completing the visit", async (reason) => {
    expect(await finishVisitAndWaiveFeeAction(waiver(reason))).toEqual({ ok: false, error: "Enter a valid booked fee and a reason for the fee waiver." });
    expect(createClient).not.toHaveBeenCalled();
  });

  it.each(IN_WORDS)("reason %j goes through every path and is stored as written", async (reason) => {
    expect(splitBillFeeFields({ ...createCheckoutFeeDraft(6000), finalFee: "40.00", reason }, 6000)).toEqual({
      ok: true, fields: { reference_fee_cents: "6000", final_amount_dollars: "40.00", adjustment_reason: reason },
    });
    await startSplitBillAction(split(reason));
    expect(S.commandCalls).toHaveLength(1);
    expect(S.commandCalls[0][1]).toMatchObject({ p_final_cents: 4000, p_fee_adjustment_reason: reason });
    expect(await recordAppointmentSettlementAction(recordCash(reason))).toMatchObject({ ok: true });
    expect(await waiveAppointmentFeeAction(waiver(reason))).toMatchObject({ ok: true });
    expect(rpc.mock.calls.map(([fn, args]) => [fn, args.p_final_fee_cents, args.p_fee_adjustment_reason])).toEqual([
      ["record_adjusted_appointment_settlement", 4000, reason],
      ["record_adjusted_appointment_settlement", 0, reason],
    ]);
  });

  it("every path stores the reason with the same whitespace handling as session checkout", async () => {
    const typed = "  Loyalty \n\t\u00A0 discount  ";
    expect(splitBillFeeFields({ ...createCheckoutFeeDraft(6000), finalFee: "40.00", reason: typed }, 6000)).toMatchObject({
      ok: true, fields: { adjustment_reason: "Loyalty discount" },
    });
    await startSplitBillAction(split(typed));
    expect(S.commandCalls[0][1]).toMatchObject({ p_fee_adjustment_reason: "Loyalty discount" });
    await recordAppointmentSettlementAction(recordCash(typed));
    await waiveAppointmentFeeAction(waiver(typed));
    expect(rpc.mock.calls.map(([, args]) => args.p_fee_adjustment_reason)).toEqual(["Loyalty discount", "Loyalty discount"]);
  });
});
