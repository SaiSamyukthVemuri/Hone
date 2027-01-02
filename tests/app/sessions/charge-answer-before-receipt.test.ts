import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SendPaymentChargeReceiptResult } from "@/lib/billing/payment-receipt";

const h = vi.hoisted(() => ({
  order: [] as string[],
  charge: {} as Record<string, unknown>,
  settle: (() => {}) as (r: unknown) => void,
  fail: (() => {}) as (e: unknown) => void,
  afterThrows: false,
  kept: [] as Promise<unknown>[],
  alerts: [] as Array<{ event: string }>,
}));

vi.mock("next/server", () => ({
  after: (work: Promise<unknown>) => {
    if (h.afterThrows) throw new Error("`after` was called outside a request scope");
    h.kept.push(work);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => { h.order.push("revalidate"); } }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", active: true },
    studio: { id: "studio-1", timezone: "America/Toronto" },
  }),
}));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => {} }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { event: string }) => { h.alerts.push(a); } }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => ({ data: { session_id: "sess-1", currency: "cad" }, error: null });
      return q;
    },
  }),
}));
vi.mock("@/lib/billing/authoritative-session-payment", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getAuthoritativeSessionPaymentAmount: async () => ({
    ok: true,
    result: { kind: "resolved", amountCents: 12_000, serviceName: "Electrolysis" },
    appointmentId: "appt-1",
  }),
}));
const runCharge = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/session-payment-charge", () => ({ runSessionPaymentCharge: runCharge }));
const sendReceipt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/payment-receipt", () => ({ sendPaymentChargeReceipt: sendReceipt }));

import { executeSessionPaymentChargeAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions";

const COMMITTED = { ok: true, outcome: "succeeded", stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1", committedNow: true };
const SENT: SendPaymentChargeReceiptResult = { ok: true, status: "sent", emailTo: "client@example.com" };

function form(): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ attempt_id: "attempt-1", confirm_charge: "true", expected_currency: "cad", client_id: "client-1", session_id: "sess-1" })) fd.set(k, v);
  return fd;
}

const STILL_WAITING = Symbol("still waiting");
const within = <T,>(work: Promise<T>, ms = 200): Promise<T | typeof STILL_WAITING> =>
  Promise.race([work, new Promise<typeof STILL_WAITING>((r) => setTimeout(() => r(STILL_WAITING), ms))]);

async function charged() {
  const answer = await within(executeSessionPaymentChargeAction(form()));
  if (answer === STILL_WAITING) throw new Error("the charge answer waited for the receipt");
  if (!answer.ok) throw new Error(answer.error);
  return answer;
}

beforeEach(() => {
  Object.assign(h, { order: [], afterThrows: false, kept: [], alerts: [] });
  runCharge.mockReset().mockImplementation(async () => { h.order.push("charge saved"); return COMMITTED; });
  sendReceipt.mockReset().mockImplementation(() => {
    h.order.push("receipt started");
    return new Promise((resolve, reject) => { h.settle = resolve; h.fail = reject; });
  });
});

describe("the charge answer does not wait for the receipt", () => {
  it("answers while the receipt is still being sent, after the payment is saved", async () => {
    const answer = await charged();
    expect(answer).toMatchObject({ ok: true, outcome: "succeeded", stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" });
    expect(h.order).toEqual(["charge saved", "revalidate", "receipt started"]);
    expect(await within(Promise.resolve(answer.receipt), 20)).toBe(STILL_WAITING);
    h.settle(SENT);
    expect(await answer.receipt).toEqual({ state: "sent", emailTo: "client@example.com" });
  });

  it("keeps the runtime open until the receipt has settled", async () => {
    const answer = await charged();
    expect(h.kept.length).toBeGreaterThan(0);
    expect(await within(Promise.all(h.kept), 20)).toBe(STILL_WAITING);
    h.settle(SENT);
    await answer.receipt;
    expect(await within(Promise.all(h.kept))).not.toBe(STILL_WAITING);
  });

  it("waits as before when nothing would keep the runtime open", async () => {
    h.afterThrows = true;
    const pending = executeSessionPaymentChargeAction(form());
    expect(await within(pending, 50)).toBe(STILL_WAITING);
    h.settle(SENT);
    const answer = await pending;
    expect(answer.ok && (await answer.receipt)).toEqual({ state: "sent", emailTo: "client@example.com" });
  });

  it.each([
    ["no address", { ok: false, reason: "client_email_missing", message: "Client has no email on file." }, { state: "not_sent", message: "Client has no email on file." }],
    ["refused", { ok: false, reason: "send_failed_terminal", message: "Receipt email failed." }, { state: "not_sent", message: "Receipt email failed." }],
    ["a refund came first", { ok: false, reason: "blocked_by_refund", message: "Skipped because of a refund." }, { state: "not_sent", message: "Skipped because of a refund." }],
    ["a person pressed Send first", { ok: false, reason: "already_sent", message: "Already sent.", emailTo: "client@example.com" }, { state: "sent", emailTo: "client@example.com" }],
    ["another send holds it", { ok: false, reason: "in_flight", message: "In flight." }, { state: "unknown" }],
    ["delivery unknown", { ok: false, reason: "send_ambiguous_state_not_recorded", message: "Unknown." }, { state: "unknown" }],
  ])("reports the real result: %s", async (_label, result, expected) => {
    const answer = await charged();
    h.settle(result);
    expect(await answer.receipt).toEqual(expected);
  });

  it("a receipt that throws is unknown, still alerts, and never rejects into the charge", async () => {
    const answer = await charged();
    h.fail(new Error("provider exploded"));
    expect(await answer.receipt).toEqual({ state: "unknown" });
    expect(h.alerts.map((a) => a.event)).toEqual(["auto_payment_receipt_threw"]);
  });

  it("a second press on a saved charge sends nothing", async () => {
    runCharge.mockResolvedValue({ ...COMMITTED, committedNow: false });
    const answer = await charged();
    expect(await answer.receipt).toEqual({ state: "not_attempted" });
    expect(sendReceipt).not.toHaveBeenCalled();
  });

  it("a charge that did not go through starts no receipt", async () => {
    runCharge.mockResolvedValue({ ok: false, outcome: "needs_manual_review", message: "Check Stripe." });
    const answer = await executeSessionPaymentChargeAction(form());
    expect(answer).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect("receipt" in answer).toBe(false);
    expect(sendReceipt).not.toHaveBeenCalled();
  });
});
