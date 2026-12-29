import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import {
  chargeManualFeeAttemptAction, cancelManualFeeChargeAttemptAction, closeDeclinedFeeAttemptAction, sendFeeReceiptAction, refundFeeAttemptAction,
} from "@/app/(app)/calendar/[id]/manual-fee-actions";
import {
  executeSessionPaymentChargeAction, sendPaymentChargeReceiptAction, refundPaymentChargeAttemptAction,
} from "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions";
import { runSplitCardPaymentAction, markRefundReviewedAction, sendSplitCardReceiptAction } from "@/app/(app)/visit-payment-actions";

const studio = { id: "studio", timezone: "UTC" };
const practitioner = { id: "owner", role: "owner", active: true };
const appointment = "10000000-0000-4000-8000-000000000001";
const attempt = "20000000-0000-4000-8000-000000000002";
const refund = "30000000-0000-4000-8000-000000000003";
const ids = { studioId: studio.id, practitionerId: practitioner.id, attemptId: attempt };
const capture = vi.fn();
const alert = vi.fn();
let row: Record<string, unknown>;
let writes: number;
const charges = new Set<string>();
const receipts = new Set<string>();
const refunds = new Set<string>();
const reviews = new Set<string>();

// Use the PostgREST client with a synthetic transport. Every conditional update
// matches against the current row, while both reads can see the same snapshot.
const db = createClient("https://example.test", "synthetic", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    expect(pathname).toBe("/rest/v1/payment_charge_attempts");
    const matches = Array.from(searchParams).every(([key, filter]) => {
      if (key === "select") return true;
      if (filter === "not.is.null") return row[key] != null;
      if (filter === "is.null") return row[key] === null;
      return filter === "eq." + row[key];
    });
    if (matches && init?.method === "PATCH") {
      Object.assign(row, JSON.parse(String(init.body)));
      writes++;
    }
    return Response.json(matches ? [row] : []);
  } },
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ studio, practitioner }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: (name: string) => capture(name) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (args: unknown) => alert(args) }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: async () => ({ paymentIntents: {
    retrieve: async (id: string) => ({
      id, status: "canceled", amount_received: 0, amount: 7500, currency: "cad", livemode: false,
      metadata: { hone_session_payment_charge_attempt_id: attempt },
    }),
  } }),
}));
vi.mock("@/lib/billing/authoritative-session-payment", () => ({
  getAuthoritativeSessionPaymentAmount: async () => ({ ok: true, result: { kind: "resolved", amountCents: 7500 } }),
}));

// Simulate the durable claim contracts at the billing-service boundary. The
// actions, automatic receipt decision and declined-attempt repair run for real.
function claim(store: Set<string>, args: typeof ids) {
  expect(args).toMatchObject(ids);
  if (store.has(args.attemptId)) return false;
  store.add(args.attemptId);
  return true;
}
vi.mock("@/lib/billing/session-payment-charge", () => ({
  runSessionPaymentCharge: async (args: typeof ids) => {
    const committedNow = claim(charges, args);
    if (committedNow) row.status = "succeeded";
    return { ok: true, outcome: "succeeded", committedNow, stripePaymentIntentId: "pi_test", stripeChargeId: "ch_test" };
  },
}));
vi.mock("@/lib/billing/payment-receipt", () => ({
  sendPaymentChargeReceipt: async (args: typeof ids) => claim(receipts, args)
    ? { ok: true, emailTo: "client@example.test" }
    : { ok: false, reason: "already_sent", message: "Already sent" },
}));
vi.mock("@/lib/billing/payment-refund", () => ({
  refundPaymentChargeAttempt: async (args: typeof ids) => claim(refunds, args)
    ? { ok: true, stripeRefundId: "re_test", refundedAt: new Date().toISOString(), refundAmountCents: 7500 }
    : { ok: false, outcome: "already_refunded", message: "Already refunded" },
}));
vi.mock("@/lib/billing/visit-payments", () => ({
  readSplitPaymentsSwitch: async () => "on",
  loadVisitLedger: async (studioId: string, appointmentId: string) => {
    expect([studioId, appointmentId]).toEqual([studio.id, appointment]);
    return { ok: true, ledger: {
      bill: { totalCents: 7500, currency: "cad" }, externals: [], refunds: [],
      cards: [{ id: attempt, status: row.status, amountCents: 7500, test: true }],
    } };
  },
  callCommand: async (name: string, args: { p_refund_id: string }) => {
    expect(name).toBe("mark_payment_refund_reviewed");
    expect(args).toEqual({ p_studio_id: studio.id, p_refund_id: refund });
    if (reviews.has(args.p_refund_id)) return { result: "already_reviewed" };
    reviews.add(args.p_refund_id);
    return { result: "reviewed" };
  },
}));

function form() {
  const data = new FormData();
  for (const [k, v] of Object.entries({
    attempt_id: attempt, appointment_id: appointment, refund_id: refund, expected_currency: "cad",
    session_id: "session", client_id: "client", confirm_charge: "true", cancelled_reason: "Duplicate",
  })) data.set(k, v);
  return data;
}

beforeEach(() => {
  row = {
    id: attempt, studio_id: studio.id, client_id: "client", appointment_id: appointment, session_id: "session",
    amount_cents: 7500, currency: "cad", status: "succeeded", visit_bill_id: null, stripe_livemode: false,
  };
  writes = 0;
  vi.clearAllMocks();
  for (const store of [charges, receipts, refunds, reviews]) store.clear();
});

it("6301: only the winning execution reports a new charge and sends an automatic receipt", async () => {
  row.status = "ready";
  const pair = await replayPair(() => executeSessionPaymentChargeAction(form()));
  expect(pair.every(r => r.ok)).toBe(true);
  expect(pair.filter(r => r.ok && r.receipt?.attempted)).toHaveLength(1);
  expect(await executeSessionPaymentChargeAction(form())).toMatchObject({ ok: true, receipt: { attempted: false } });
  expect([...charges]).toEqual([attempt]);
  expect([...receipts]).toEqual([attempt]);
  expect(capture.mock.calls).toEqual([["payment_charge_executed"]]);
});

it("6302: split execution converges on one paid card with no remaining test card room", async () => {
  Object.assign(row, { status: "ready", visit_bill_id: "bill" });
  const results = await replayPair(() => runSplitCardPaymentAction(form()));
  for (const result of [...results, await runSplitCardPaymentAction(form())]) {
    expect(result).toMatchObject({ outcome: "succeeded", state: { balance: { cardCollectableCents: 0 } } });
  }
  expect(row.status).toBe("succeeded");
  expect([...charges]).toEqual([attempt]);
  expect([...receipts]).toEqual([attempt]);
  expect(capture.mock.calls).toEqual([["payment_charge_executed"]]);
});

it("6303: concurrent reconciliation of an already canceled Stripe intent closes and audits once", async () => {
  Object.assign(row, {
    status: "failed", charge_reason: "no_show_fee", stripe_account_id: "acct_test", stripe_payment_intent_id: "pi_test",
    stripe_status: "requires_payment_method", stripe_charge_id: null, charged_at: null,
  });
  const pair = await replayPair(() => closeDeclinedFeeAttemptAction(form()));
  expect(pair.every(r => r.ok)).toBe(true);
  expect(await closeDeclinedFeeAttemptAction(form())).toEqual({ ok: true });
  expect(row).toMatchObject({ status: "failed", stripe_status: "canceled", charged_at: null });
  expect(alert.mock.calls.map(([args]) => args.event)).toEqual(["payment_charge_declined_attempt_closed"]);
  expect(writes).toBe(1);
});

it("6304: cancel a ready fee once", async () => {
  row.status = "ready";
  const pair = await replayPair(() => cancelManualFeeChargeAttemptAction(form()));
  expect(pair.filter(r => r.ok)).toHaveLength(1);
  expect(row).toMatchObject({ status: "cancelled", cancelled_reason: "Duplicate", cancelled_by_practitioner_id: practitioner.id });
  expect(writes).toBe(1);
});

it("6305: one mark per reviewed refund", async () => {
  const pair = await replayPair(() => markRefundReviewedAction(form()));
  expect(pair.every(r => r.ok)).toBe(true);
  expect(pair.map(r => r.code).sort()).toEqual(["already_reviewed", "reviewed"]);
  expect([...reviews]).toEqual([refund]);
});

it.each([
  ["6306 session", sendPaymentChargeReceiptAction],
  ["6307 manual fee", sendFeeReceiptAction],
  ["6308 split", sendSplitCardReceiptAction],
] as const)("%s receipt replays preserve one delivery", async (label, action) => {
  const split = action === sendSplitCardReceiptAction;
  if (split) row.visit_bill_id = "bill";
  const pair = await replayPair(async () => (await action(form())).ok);
  expect(pair.filter(Boolean), label).toHaveLength(split ? 2 : 1);
  expect((await action(form())).ok).toBe(split);
  expect([...receipts]).toEqual([attempt]);
});

it.each([
  ["6309 session", refundPaymentChargeAttemptAction],
  ["6310 manual fee", refundFeeAttemptAction],
] as const)("%s refund replays preserve one refund", async (label, action) => {
  const pair = await replayPair(async () => (await action(form())).ok);
  expect(pair.filter(Boolean), label).toHaveLength(1);
  expect((await action(form())).ok).toBe(false);
  expect([...refunds]).toEqual([attempt]);
  if (action === refundPaymentChargeAttemptAction) expect(capture.mock.calls).toEqual([["payment_refunded"]]);
});

it("[seed 6719] a manual fee and receipt are committed once across a pair and an hour-late retry", async () => {
  Object.assign(row, { charge_reason: "no_show_fee", status: "ready", created_at: new Date().toISOString() });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const results = await replayPair(() => chargeManualFeeAttemptAction(form()));
    expect(results.filter(result => result.ok && result.receipt?.attempted)).toHaveLength(1);
    expect(row.status).toBe("succeeded");
    vi.advanceTimersByTime(3_600_000);
    expect(await chargeManualFeeAttemptAction(form())).toMatchObject({ ok: true, receipt: { attempted: false } });
    expect([...charges]).toEqual([attempt]);
    expect([...receipts]).toEqual([attempt]);
  } finally { vi.useRealTimers(); }
});
