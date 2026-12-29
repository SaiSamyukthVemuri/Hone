import { replayPair } from "../helpers/replay";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const { whoami, client, status, quote, loadSettlement, paymentStates, isBilledVisit, complete, rpc } = vi.hoisted(() => ({
  whoami: vi.fn(), client: vi.fn(), status: vi.fn(), quote: vi.fn(), loadSettlement: vi.fn(),
  paymentStates: vi.fn(), isBilledVisit: vi.fn(), complete: vi.fn(), rpc: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: whoami }));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/billing/appointment-settlement", () => ({
  resolveAppointmentQuotedAmountCents: quote, getAppointmentSettlements: loadSettlement,
}));
vi.mock("@/lib/billing/appointment-payment-state", () => ({ getAppointmentPaymentStates: paymentStates, isBilledVisit }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: complete }));

import { finishVisitAndWaiveFeeAction, waiveAppointmentFeeAction } from "@/app/(app)/appointment-settlement-actions";

const STUDIO = "studio";
const APPT = "appointment";
const SETTLEMENT = "settlement";
const defaultForm = {
  appointment_id: APPT, amount_cents: "9000", reference_fee_cents: "9000",
  final_fee_cents: "0", fee_adjustment_reason: "Courtesy",
};

function form(fields: Partial<typeof defaultForm> = {}) {
  const fd = new FormData();
  for (const [key, value] of Object.entries({ ...defaultForm, ...fields })) fd.set(key, value);
  return fd;
}

function readback(method: string, amountCents = 9000, quotedAmountCents = 0) {
  return { ok: true, byAppointmentId: new Map([[APPT, { id: SETTLEMENT, method, amountCents, quotedAmountCents }]]) };
}

beforeEach(() => {
  vi.resetAllMocks();
  whoami.mockResolvedValue({ practitioner: { role: "owner", active: true }, studio: { id: STUDIO, timezone: "UTC" } });
  status.mockResolvedValue({ data: { status: "confirmed" }, error: null });
  const builder = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: status };
  client.mockResolvedValue({ from: vi.fn().mockReturnValue(builder), rpc });
  quote.mockResolvedValue(9000);
  paymentStates.mockResolvedValue(new Map([[APPT, "chargeable"]]));
  isBilledVisit.mockReturnValue(false);
  complete.mockResolvedValue({ ok: true });
  rpc.mockResolvedValue({ data: [{ result: "recorded", settlement_id: SETTLEMENT }], error: null });
});

describe("finish visit and waive fee in one action", () => {
  it("records the exact full waiver only after successful appointment completion", async () => {
    expect(await finishVisitAndWaiveFeeAction(form())).toEqual({ ok: true, message: "Visit completed and fee waived." });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0].get("appointment_id")).toBe(APPT);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("record_adjusted_appointment_settlement", {
      p_studio_id: STUDIO, p_appointment_id: APPT, p_method: "waived", p_amount_cents: 9000,
      p_reference_fee_cents: 9000, p_final_fee_cents: 0, p_fee_adjustment_reason: "Courtesy", p_note: null, p_livemode: false,
    });
    expect(complete.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]);
  });

  it.each([{ role: "practitioner", active: true }, { role: "owner", active: false }])("refuses $role (active $active) before any payment access", async practitioner => {
    whoami.mockResolvedValue({ practitioner, studio: { id: STUDIO, timezone: "UTC" } });
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: false });
    expect(client).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    { fee_adjustment_reason: "" }, { final_fee_cents: "1000" },
    { amount_cents: "8500" }, { reference_fee_cents: "0" }, { appointment_id: "" },
  ])("rejects an invalid full-waiver request (%j) before completion", async fields => {
    expect(await finishVisitAndWaiveFeeAction(form(fields))).toMatchObject({ ok: false });
    expect(client).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([10000, null])("does not complete the visit if the booked price has changed or cannot be read (%s)", async nextQuote => {
    quote.mockResolvedValue(nextQuote);
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: false, error: expect.stringContaining("booked price has changed") });
    expect(complete).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["paid", "processing", "unavailable", "settled_cash", "free"])("refuses the current payment state %s before completion", async state => {
    paymentStates.mockResolvedValue(new Map([[APPT, state]]));
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: false });
    expect(complete).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a split visit, even when it appears chargeable", async () => {
    isBilledVisit.mockReturnValue(true);
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: false });
    expect(complete).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("honors a failed completion without recording a waiver", async () => {
    complete.mockResolvedValue({ ok: false, error: "This appointment hasn't started yet." });
    expect(await finishVisitAndWaiveFeeAction(form())).toEqual({ ok: false, error: "This appointment hasn't started yet." });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not rerun completion when another request completed the visit first", async () => {
    status.mockResolvedValue({ data: { status: "completed" }, error: null });
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: true });
    expect(complete).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("recovers completion when a concurrent request completes between read and command", async () => {
    status.mockResolvedValueOnce({ data: { status: "confirmed" }, error: null });
    status.mockResolvedValueOnce({ data: { status: "completed" }, error: null });
    complete.mockResolvedValue({ ok: false, error: "Only confirmed appointments can be marked complete." });
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: true });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("reports completion separately if the atomic waiver rejects a newly changed fee", async () => {
    rpc.mockResolvedValue({ data: [{ result: "fee_changed" }], error: null });
    expect(await finishVisitAndWaiveFeeAction(form())).toEqual({
      ok: false, completed: true, error: expect.stringContaining("Visit completed, but the fee waiver was not recorded."),
    });
  });

  it("reports an uncertain waiver result truthfully after completion", async () => {
    rpc.mockRejectedValue(new Error("lost response"));
    expect(await finishVisitAndWaiveFeeAction(form())).toEqual({
      ok: false, completed: true, error: expect.stringContaining("could not be confirmed"),
    });
  });

  it("allows an existing matching waiver to resolve the retry without creating another record", async () => {
    status.mockResolvedValue({ data: { status: "completed" }, error: null });
    rpc.mockResolvedValue({ data: [{ result: "already_settled", settlement_id: SETTLEMENT }], error: null });
    loadSettlement.mockResolvedValue(readback("waived"));
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: true });
    expect(complete).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([["paid_cash", 9000, 9000], ["waived", 7000, 0], ["waived", 9000, 9000]])("does not report a conflicting outcome (%s, %s, %s) as a waiver", async (method, amount, quoted) => {
    status.mockResolvedValue({ data: { status: "completed" }, error: null });
    rpc.mockResolvedValue({ data: [{ result: "already_settled", settlement_id: SETTLEMENT }], error: null });
    loadSettlement.mockResolvedValue(readback(method, amount, quoted));
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: false, completed: true });
    expect(await waiveAppointmentFeeAction(form())).toMatchObject({ ok: false, code: "already_settled" });
    expect(complete).not.toHaveBeenCalled();
  });

  it("does not claim success when the current settlement cannot be verified", async () => {
    rpc.mockResolvedValue({ data: [{ result: "already_settled", settlement_id: SETTLEMENT }], error: null });
    loadSettlement.mockResolvedValue({ ok: false });
    expect(await finishVisitAndWaiveFeeAction(form())).toMatchObject({ ok: false, completed: true });
  });
});

it.each([
  [6717, waiveAppointmentFeeAction],
  [6718, finishVisitAndWaiveFeeAction],
] as const)("[seed %i] concurrent waivers converge on one completed visit and one matching waiver", async (_seed, run) => {
  const states = await vi.importActual<typeof import("@/lib/billing/appointment-payment-state")>("@/lib/billing/appointment-payment-state");
  const calendar = await vi.importActual<typeof import("@/app/(app)/calendar/actions")>("@/app/(app)/calendar/actions");
  const stateRead = vi.spyOn(states, "getAppointmentPaymentStates").mockImplementation(paymentStates);
  const billed = vi.spyOn(states, "isBilledVisit").mockImplementation(isBilledVisit);
  const finish = vi.spyOn(calendar, "markAppointmentCompleteAction").mockImplementation(complete);
  onTestFinished(() => { stateRead.mockRestore(); billed.mockRestore(); finish.mockRestore(); });
  let completed = run === waiveAppointmentFeeAction;
  let transitions = 0;
  let recorded = 0;
  status.mockImplementation(async () => ({ data: { status: completed ? "completed" : "confirmed" }, error: null }));
  complete.mockImplementation(async () => {
    if (completed) return { ok: false, error: "Only confirmed appointments can be marked complete." };
    completed = true;
    transitions++;
    return { ok: true };
  });
  rpc.mockImplementation(async (_fn, args) => {
    expect(completed).toBe(true);
    expect(args).toMatchObject({ p_method: "waived", p_appointment_id: APPT, p_amount_cents: 9000 });
    const result = recorded ? "already_settled" : "recorded";
    if (!recorded) recorded++;
    return { data: [{ result, settlement_id: SETTLEMENT }], error: null };
  });
  loadSettlement.mockResolvedValue(readback("waived"));
  const pair = await replayPair(async () => await run(form()));
  for (const result of pair) expect(result).toMatchObject({ ok: true });
  expect(recorded).toBe(1);
  expect(transitions).toBe(run === waiveAppointmentFeeAction ? 0 : 1);
  expect(loadSettlement).toHaveBeenCalledTimes(1);
});
