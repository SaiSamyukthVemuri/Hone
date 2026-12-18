import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { guard, rpc, livemode } = vi.hoisted(() => ({ guard: vi.fn(), rpc: vi.fn(), livemode: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/desk/guard", () => ({ requireReceptionistWithStudio: guard }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: livemode }));
import { getDeskCheckoutAction, recordDeskPaymentAction } from "@/app/(desk)/desk/checkout-actions";
import { deskMethodsFor, parseDeskCheckout } from "@/lib/desk/checkout";

const studioId = "00000000-0000-4000-8000-000000000001";
const appointmentId = "00000000-0000-4000-8000-000000000002";
const READ_ROW = { appointment_status: "completed", quoted_amount_cents: 22500, currency: "cad", payment_country: "CA", payment: "none", settled_method: null };

beforeEach(() => {
  vi.resetAllMocks();
  guard.mockResolvedValue({ studioId, receptionistId: "r", displayName: "Desk" });
  livemode.mockReturnValue(false);
});

describe("reading a visit's checkout", () => {
  it("reads through the desk function for the session's studio and returns only the parsed checkout", async () => {
    rpc.mockResolvedValue({ data: [READ_ROW], error: null });
    expect(await getDeskCheckoutAction({ studioId, appointmentId })).toEqual({
      ok: true,
      checkout: { appointmentStatus: "completed", amountCents: 22500, currency: "cad", methods: ["paid_cash", "paid_e_transfer", "paid_other_external"], payment: "none", settledMethod: null, remainingCents: null },
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("receptionist_visit_checkout", { p_studio_id: studioId, p_appointment_id: appointmentId });
  });
  it("a US studio is not offered e-transfer", () => {
    expect(deskMethodsFor("US")).toEqual(["paid_cash", "paid_other_external"]);
    expect(parseDeskCheckout({ ...READ_ROW, payment_country: "US", currency: "usd" })?.methods).toEqual(["paid_cash", "paid_other_external"]);
  });
  it("the read keeps the real settlement: paid, still owes and waived are distinct states, never one 'settled'", () => {
    expect(parseDeskCheckout({ ...READ_ROW, payment: "paid", settled_method: "paid_cash" })).toMatchObject({ payment: "paid", settledMethod: "paid_cash" });
    expect(parseDeskCheckout({ ...READ_ROW, payment: "still_owes", settled_method: "still_owes" })).toMatchObject({ payment: "still_owes" });
    expect(parseDeskCheckout({ ...READ_ROW, payment: "waived", settled_method: "waived" })).toMatchObject({ payment: "waived" });
    expect(parseDeskCheckout({ ...READ_ROW, payment: "partial", settled_method: "paid_cash", remaining_cents: 5000 })).toMatchObject({ payment: "partial", remainingCents: 5000 });
    expect(parseDeskCheckout({ ...READ_ROW, payment: "partial", settled_method: "paid_cash", remaining_cents: null })).toBeNull();
    expect(parseDeskCheckout({ ...READ_ROW, payment: "paid", settled_method: "paid_cash", remaining_cents: null })).toMatchObject({ remainingCents: null });
  });
  it("an unexpected reply, an error or no row is unavailable", async () => {
    for (const reply of [{ data: [], error: null }, { data: [{ ...READ_ROW, payment: "refunded" }], error: null }, { data: [{ ...READ_ROW, payment: "settled" }], error: null }, { data: null, error: { code: "42501" } }]) {
      rpc.mockResolvedValueOnce(reply);
      expect((await getDeskCheckoutAction({ studioId, appointmentId })).ok).toBe(false);
    }
  });
});

describe("recording a payment at the desk", () => {
  it("sends the method and the amount the desk SAW; the database records its own quote", async () => {
    rpc.mockResolvedValue({ data: [{ result: "recorded", settlement_id: "x" }], error: null });
    expect(await recordDeskPaymentAction({ studioId, appointmentId, method: "paid_cash", amountCents: 22500 })).toEqual({
      ok: true, code: "recorded", message: "Payment recorded. The visit is checked out.",
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("receptionist_record_appointment_settlement", {
      p_studio_id: studioId, p_appointment_id: appointmentId, p_method: "paid_cash", p_seen_amount_cents: 22500, p_note: null, p_livemode: false,
    });
  });
  it("DENIED before any database call: waived, still owes, a refund-like or unknown method, a bad amount, a bad id, another studio", async () => {
    for (const input of [
      { studioId, appointmentId, method: "waived", amountCents: 22500 },
      { studioId, appointmentId, method: "still_owes", amountCents: 22500 },
      { studioId, appointmentId, method: "refund", amountCents: 22500 },
      { studioId, appointmentId, method: "paid_card", amountCents: 22500 },
      { studioId, appointmentId, method: "paid_cash", amountCents: -1 },
      { studioId, appointmentId, method: "paid_cash", amountCents: 1.5 },
      { studioId, appointmentId: "nope", method: "paid_cash", amountCents: 22500 },
      { studioId: "00000000-0000-4000-8000-000000000009", appointmentId, method: "paid_cash", amountCents: 22500 },
    ]) {
      expect((await recordDeskPaymentAction(input)).ok, JSON.stringify(input)).toBe(false);
    }
    expect(guard).toHaveBeenCalledTimes(8);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("the database's refusals reach the desk in plain words and are never reported as recorded", async () => {
    const cases: Array<[unknown, string]> = [
      [{ data: [{ result: "owner_only" }], error: null }, "Only the studio owner can do that."],
      [{ data: [{ result: "owner_recorded_still_owes" }], error: null }, "The studio owner recorded that the client still owes for this visit. Nothing was recorded. Ask the studio owner to record the payment."],
      [{ data: [{ result: "owner_recorded_waived" }], error: null }, "The studio owner waived the fee for this visit. Nothing was recorded. Ask the studio owner before taking a payment."],
      [{ data: [{ result: "fee_changed" }], error: null }, "The price for this visit changed. Reload to see the current amount before recording a payment."],
      [{ data: [{ result: "card_attempt_open" }], error: null }, "A card charge has been prepared for this visit. The studio owner must run or cancel it first."],
      [{ data: [{ result: "tax_owner_only" }], error: null }, "This studio charges tax on visits. The studio owner records this payment."],
      [{ data: null, error: { code: "PY004", message: "visit_is_billed: x" } }, "This visit uses split payments. The studio owner takes its payments."],
      [{ data: null, error: { code: "23514", message: "settlement_method_unavailable: x" } }, "E-transfer is not available for this studio. Choose Cash or Other."],
      [{ data: null, error: { code: "42501", message: "not_authorized" } }, "Your front desk access changed. Reload the desk."],
      [{ data: null, error: { code: "08006" } }, "We couldn't confirm whether the payment was recorded. Reload the visit before trying again."],
    ];
    for (const [reply, message] of cases) {
      rpc.mockResolvedValueOnce(reply);
      expect(await recordDeskPaymentAction({ studioId, appointmentId, method: "paid_cash", amountCents: 22500 })).toMatchObject({ ok: false, message });
    }
  });
  it("a replay of a paid desk record is still ok: already_settled means the visit is paid", async () => {
    rpc.mockResolvedValue({ data: [{ result: "already_settled", settlement_id: "x" }], error: null });
    expect(await recordDeskPaymentAction({ studioId, appointmentId, method: "paid_cash", amountCents: 22500 })).toEqual({
      ok: true, code: "already_settled", message: "This visit already has a payment recorded. Nothing was changed.",
    });
  });
});

describe("source: the desk offers no owner-only money action", () => {
  it("the desk checkout calls only the two desk functions and no owner payment action", () => {
    const code = (f: string) => readFileSync(f, "utf8").replace(/\/\/.*$/gm, "");
    const actions = code("app/(desk)/desk/checkout-actions.ts");
    const ui = code("app/(desk)/desk/DeskCheckout.tsx");
    expect([...actions.matchAll(/rpc\("(\w+)"/g)].map((m) => m[1])).toEqual(["receptionist_visit_checkout", "receptionist_record_appointment_settlement"]);
    for (const src of [actions, ui]) {
      expect(src).not.toMatch(/createAdminClient|refund|waive|supersede|still_owes|prepareSessionPayment|executeSessionPayment|visit-payment-actions|appointment-settlement-actions/i);
    }
  });
});
