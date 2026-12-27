import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const S = vi.hoisted(() => ({ charts: [] as string[], chartsFail: false, attempts: [] as unknown[], attemptsFail: false, attemptReads: 0 }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
function builder(result: () => unknown) {
  const q: Record<string, unknown> = {};
  for (const name of ["select", "eq", "is", "neq", "in", "order"]) q[name] = () => q;
  q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve);
  return q;
}
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ from: () => builder(() => { S.attemptReads++; return S.attemptsFail ? { data: null, error: { code: "x" } } : { data: S.attempts, error: null }; }) }),
}));
import type { AttemptRow } from "@/lib/billing/appointment-card-guard";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
import { eligibilityOnThisChart, PAID_ON_OTHER_CHART_REASON, pickPaymentChart, visitPaymentChart } from "@/lib/billing/visit-payment-chart";

const attempt = (session_id: string, status: string, more: Partial<AttemptRow> = {}): AttemptRow => ({
  id: `${session_id}-${status}`, created_at: new Date().toISOString(), session_id, status, stripe_livemode: true, stripe_payment_intent_id: null,
  charged_at: null, refund_status: null, refund_amount_cents: null, amount_cents: 5000, visit_bill_id: null, ...more,
});
const refunded = (id: string, more: Partial<AttemptRow> = {}) => attempt(id, "succeeded", { refund_status: "succeeded", refund_amount_cents: 5000, ...more });
// "new" is the newest live chart, "old" the earlier one.
const pick = (attempts: AttemptRow[], livemode = true) => pickPaymentChart(["new", "old"], attempts, livemode);

describe("which of a visit's two charts checkout uses", () => {
  it("the newest when no card payment exists, or only a declined one", () => {
    expect(pick([])).toBe("new");
    expect(pick([attempt("old", "failed")])).toBe("new");
  });
  it.each([
    ["paid", attempt("old", "succeeded")],
    ["sent to Stripe", attempt("old", "pending_stripe")],
    ["refunded in part", refunded("old", { refund_amount_cents: 2000 })],
  ])("the chart whose payment is %s, before a payment prepared on the newest", (_, money) => {
    expect(pick([attempt("new", "ready"), money])).toBe("old");
  });
  it("the chart with a prepared payment, but not once that payment has expired", () => {
    expect(pick([attempt("old", "ready")])).toBe("old");
    expect(pick([attempt("old", "ready", { created_at: "2026-01-01T00:00:00Z" })])).toBe("new");
  });
  it("prepared on both and one of them paid: the paid one", () => {
    expect(pick([attempt("new", "ready"), attempt("old", "ready"), attempt("old", "succeeded")])).toBe("old");
  });
  it("after a full refund on the newest, the other chart, because a refunded chart cannot be charged again", () => {
    expect(pick([refunded("new")])).toBe("old");
    expect(pick([refunded("old")])).toBe("new");
    expect(pick([refunded("new"), refunded("old")])).toBe("new");
  });
  it("a test payment does not decide for a live studio, and a split payment follows its bill", () => {
    expect(pick([attempt("old", "succeeded", { stripe_livemode: false })])).toBe("new");
    expect(pick([attempt("old", "succeeded", { stripe_livemode: false })], false)).toBe("old");
    expect(pick([attempt("old", "succeeded", { visit_bill_id: "bill" })])).toBe("new");
  });
});

describe("reading the visit's charts", () => {
  const db = { from: () => builder(() => (S.chartsFail ? { data: null, error: { code: "x" } } : { data: S.charts.map((id) => ({ id })), error: null })) } as never;
  const read = () => visitPaymentChart(db, { studioId: "studio", appointmentId: "visit" });
  beforeEach(() => Object.assign(S, { charts: [], chartsFail: false, attempts: [], attemptsFail: false, attemptReads: 0 }));

  it("asks for payments only when the visit has more than one chart", async () => {
    expect(await read()).toEqual({ ok: true, sessionId: null });
    S.charts = ["only"];
    expect(await read()).toEqual({ ok: true, sessionId: "only" });
    expect(S.attemptReads).toBe(0);
    S.charts = ["new", "old"]; S.attempts = [attempt("old", "succeeded")];
    expect(await read()).toEqual({ ok: true, sessionId: "old" });
    expect(S.attemptReads).toBe(1);
  });
  it("chooses no chart when a read fails", async () => {
    S.chartsFail = true;
    expect(await read()).toEqual({ ok: false });
    Object.assign(S, { chartsFail: false, charts: ["new", "old"], attemptsFail: true });
    expect(await read()).toEqual({ ok: false });
  });
});

describe("the payment card of the chart that does not hold the payment", () => {
  const eligible = { eligible: true, existingAttempts: [] } as unknown as SessionPaymentEligibility;
  it("offers no charge while the visit's card payment is on the other chart, and says where it is", () => {
    for (const state of ["paid", "processing", "refunded", "refund_pending"] as const) {
      expect(eligibilityOnThisChart(eligible, state, true)).toMatchObject({ eligible: false, blockingReasons: [PAID_ON_OTHER_CHART_REASON] });
    }
  });
  it("changes nothing with one chart, before a payment, after a full refund, or on the chart that holds the payment", () => {
    expect(eligibilityOnThisChart(eligible, "paid", false)).toBe(eligible);
    expect(eligibilityOnThisChart(eligible, "chargeable", true)).toBe(eligible);
    expect(eligibilityOnThisChart(eligible, "refunded_full", true)).toBe(eligible);
    const holder = { ...eligible, existingAttempts: [{ status: "succeeded" }] } as unknown as SessionPaymentEligibility;
    expect(eligibilityOnThisChart(holder, "paid", true)).toBe(holder);
  });
});
