import { beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { readFileSync } from "node:fs";

// ===========================================================================
// PAY-CCY-01 (#824) — EVERY LEDGER WRITER CHECKS THE PROVIDER'S MONEY FIRST
// ===========================================================================
//
// A payment_charge_attempts row fixes its amount_cents and currency when it is
// prepared. Six writers later record a Stripe object onto it: the synchronous
// charge, the reconcile re-read, the refund, and the succeeded / failed /
// refunded webhooks. Each now refuses to record an object whose amount or
// currency differs from the row's: critical alert, no ledger write.
//
// This file drives the REAL writers with a scripted admin client and a fake
// Stripe, because the question is whether each writer actually REACHES the
// check before it writes, which a source grep cannot answer. Every refusal has
// a matching-money control in the same block proving the writer still writes
// when the money agrees, in CAD and in USD alike.

class Tripwire extends Error {}

const h = vi.hoisted(() => ({
  livemode: false,
  /** The (studioId, purpose, payment identity) every getSessionPaymentStripe call received. */
  seamArgs: [] as unknown[][],
  /** When set, the seam refuses like the resolver does for a payment whose account or mode is not the studio's current one. */
  seamBoundAccount: null as null | string,
  rows: {} as Record<string, unknown>,
  updates: [] as Array<{ table: string; payload: Record<string, unknown> }>,
  rpcCalls: [] as string[],
  boundObjects: [] as Array<Record<string, unknown>>,
  updateAttempts: [] as Array<{ payload: Record<string, unknown>; filters: Array<{ column: string; value: unknown }>; matched: boolean }>,
  afterRetrieve: null as null | (() => void),
  afterClaim: null as null | (() => void),
  recheckReadError: false,
  readErrors: [] as string[],
  reads: [] as Array<{ table: string; filters: Array<{ column: string; value: unknown }> }>,
  alerts: [] as Array<{ severity: string; event: string; details: Record<string, unknown> }>,
  alertThrows: false,
  refundObservationFailure: null as null | "rpc_error" | "refused",
  claim: {} as Record<string, unknown>,
  pi: {} as Record<string, unknown>,
  createError: null as unknown,
  cancelStatus: "canceled" as string,
  failedWriteZero: false,
  pendingWriteZero: false,
  refund: {} as Record<string, unknown>,
  stripeCalls: [] as string[],
}));

const fakeStripe = {
  paymentIntents: {
    create: async () => {
      h.stripeCalls.push("pi_create");
      if (h.createError) throw h.createError;
      return h.pi;
    },
    retrieve: async () => {
      h.stripeCalls.push("pi_retrieve");
      h.afterRetrieve?.();
      return h.pi;
    },
    // Recorded, not forbidden: a SAME-money requires_action intent is still
    // cancelled (PR #320); a money-mismatched one must never be (P1 4253998912).
    cancel: async (id: string) => {
      h.stripeCalls.push("pi_cancel");
      return { ...h.pi, id, status: h.cancelStatus };
    },
  },
  refunds: {
    create: async () => {
      h.stripeCalls.push("refund_create");
      return h.refund;
    },
  },
};

vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => h.livemode,
  getStripe: () => fakeStripe,
}));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: (...args: unknown[]) => {
    h.seamArgs.push(args);
    const payment = args[2] as { accountId: string | null; livemode: boolean } | undefined;
    // Mirrors resolveStudioPlatform's C2 rule: the payment's account and mode must be the (studio, deployment mode) row's.
    if (h.seamBoundAccount !== null && args[1] === "existing_account" && (!payment || payment.livemode !== h.livemode || payment.accountId !== h.seamBoundAccount)) throw new Error("account_mismatch");
    return fakeStripe;
  },
}));
vi.mock("@/lib/ops/alerts", () => {
  const record = async (a: {
    severity: string;
    event: string;
    safeDetails?: Record<string, unknown>;
  }) => {
    h.alerts.push({ severity: a.severity, event: a.event, details: a.safeDetails ?? {} });
    if (h.alertThrows) throw new Error("synthetic diagnostic sink failure");
  };
  // Codex P2 4368957763: the durable variant reports the row as written; the
  // route-level suite drives the real writer's failure.
  return { recordOpsAlert: record, recordOpsAlertDurably: async (a: Parameters<typeof record>[0]) => { await record(a); return true; } };
});
vi.mock("@/lib/billing/charge-description", () => ({
  buildChargeDescription: () => "desc",
}));
vi.mock("@/lib/consent/current-card-authorization", () => ({
  getChargeReadyCardAuthorizationStatus: async () => ({
    kind: "signed_current",
    signatureId: "sig-1",
    templateId: "tpl-1",
    templateVersion: 3,
    signedAt: "2026-08-01T00:00:00.000Z",
  }),
}));

// A scripted admin client. Reads answer from `h.rows[table]`; every UPDATE is
// recorded and reports one affected row, so a writer that gets past its checks
// visibly writes. Inserts and deletes are never part of these flows.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      let updatePayload: Record<string, unknown> | null = null;
      const filters: Array<{ column: string; value: unknown }> = [];
      const read = () => { h.reads.push({ table, filters: [...filters] }); return ({ data: h.rows[table] && typeof h.rows[table] === "object" ? { ...(h.rows[table] as Record<string, unknown>) } : h.rows[table] ?? null, error: h.recheckReadError || h.readErrors.includes(table) ? { code: "XX000" } : null }); };
      q.select = () => {
        if (updatePayload) {
          const row = h.rows[table] as Record<string, unknown> | undefined;
          const forced = (h.pendingWriteZero && updatePayload.stripe_status && updatePayload.status === undefined)
            || (h.failedWriteZero && updatePayload.status === "failed");
          const matched = !forced && !!row && filters.every((filter) => row[filter.column] === filter.value);
          h.updateAttempts.push({ payload: updatePayload, filters: [...filters], matched });
          if (matched) {
            h.updates.push({ table, payload: updatePayload });
            Object.assign(row!, updatePayload);
          }
          return Promise.resolve({ data: matched ? [{ id: "row" }] : [], error: null });
        }
        return q;
      };
      for (const m of ["eq", "is"]) q[m] = (column: string, value: unknown) => { filters.push({ column, value }); return q; };
      for (const m of ["in", "or", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => read();
      q.single = async () => read();
      q.then = (resolve: (v: unknown) => unknown) => resolve(read());
      q.update = (payload: Record<string, unknown>) => {
        updatePayload = payload;
        return q;
      };
      q.insert = () => {
        throw new Tripwire(`unexpected insert on ${table}`);
      };
      q.delete = () => {
        throw new Tripwire(`unexpected delete on ${table}`);
      };
      return q;
    },
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      h.rpcCalls.push(name);
      if (name === "claim_session_payment_charge_attempt") {
        const row = h.rows.payment_charge_attempts as Record<string, unknown> | undefined;
        if (row && ["claimed", "already_pending"].includes(String(h.claim.result))) {
          row.status = "pending_stripe";
          if (h.claim.stripe_payment_intent_id) row.stripe_payment_intent_id = h.claim.stripe_payment_intent_id;
        }
        h.afterClaim?.();
        return { data: [h.claim], error: null };
      }
      if (name === "reconcile_bound_payment_event") {
        const row = h.rows.payment_charge_attempts as Record<string, unknown>;
        const object = args.p_object as Record<string, unknown>;
        h.boundObjects.push(object);
        const matches = args.p_attempt_id === row.id && args.p_studio_id === row.studio_id
          && args.p_stripe_account_id === row.stripe_account_id && args.p_livemode === row.stripe_livemode
          && object.customer_id === row.stripe_customer_id && object.payment_intent_id === row.stripe_payment_intent_id
          && object.amount_cents === row.amount_cents && object.currency === row.currency
          && (!row.stripe_charge_id || object.charge_id === row.stripe_charge_id);
        if (!matches) return { data: [{ result: "identity_mismatch" }], error: null };
        // These failures are injected only AFTER the original bound identity
        // matched. They model a failed/refused durable observation, not a new
        // provider object or a global successful-RPC stub.
        if (args.p_event_type === "refund.observed" && h.refundObservationFailure) {
          return h.refundObservationFailure === "rpc_error"
            ? { data: null, error: { code: "08006", message: "synthetic observation unavailable" } }
            : { data: [{ result: "refund_evidence_refused" }], error: null };
        }
        if (Array.isArray(object.charge_refund_components)) {
          if (row.stripe_charge_refund_event_id) return { data: [{ result: "already_refunded", status_before: row.status }], error: null };
          const payload = { refund_status: "succeeded", refund_amount_cents: row.amount_cents,
            refunded_at: "2026-10-21T00:00:00.000Z", stripe_charge_refund_event_id: args.p_event_id,
            stripe_charge_refund_event_created: object.event_created };
          h.updates.push({ table: "payment_charge_attempts", payload });
          Object.assign(row, payload);
          return { data: [{ result: "reconciled", status_before: row.status }], error: null };
        }
        if (args.p_event_type === "refund.observed" && object.refund_status !== "succeeded") {
          if (!["pending", "requires_action", "failed", "canceled"].includes(String(object.refund_status))) {
            return { data: [{ result: "refund_evidence_refused" }], error: null };
          }
          const failed = object.refund_status === "failed" || object.refund_status === "canceled";
          const payload = { refund_status: failed ? "failed" : "pending_stripe", stripe_refund_id: object.refund_id,
            refund_amount_cents: object.refund_amount_cents, refunded_at: null,
            refund_failure_code: failed ? `provider_refund_${object.refund_status}` : null,
            refund_failure_message_safe: failed ? "Stripe did not complete this refund." : null };
          h.updates.push({ table: "payment_charge_attempts", payload }); Object.assign(row, payload);
          return { data: [{ result: failed ? "refund_failed" : "refund_pending" }], error: null };
        }
        // G3 rehearsal 3 (PAY-002 resolution rule): model 0240's FINAL single-
        // refund branch for charge.refunded, pinned to its source below. Only
        // a provider `succeeded` completes; pending/requires_action stay
        // pending_stripe; failed/canceled fail; anything else is refused.
        if (args.p_event_type === "charge.refunded") {
          const st = object.refund_status;
          if (!["pending", "requires_action", "succeeded", "failed", "canceled"].includes(String(st))) {
            return { data: [{ result: "refund_evidence_refused" }], error: null };
          }
          if (st !== "succeeded") {
            const failedRefund = st === "failed" || st === "canceled";
            const payload = { refund_status: failedRefund ? "failed" : "pending_stripe", stripe_refund_status: st,
              stripe_refund_id: object.refund_id, refunded_at: null };
            h.updates.push({ table: "payment_charge_attempts", payload }); Object.assign(row, payload);
            return { data: [{ result: failedRefund ? "refund_failed" : "refund_pending" }], error: null };
          }
        }
        const statusBefore = row.status;
        const refund = args.p_event_type === "charge.refunded" || args.p_event_type === "refund.observed";
        const failed = args.p_event_type === "payment_intent.payment_failed";
        const payload = refund ? { refund_status: "succeeded", stripe_refund_id: object.refund_id,
          refund_amount_cents: object.refund_amount_cents, refund_failure_code: null, refund_failure_message_safe: null,
          refunded_at: "2026-10-21T00:00:00.000Z" }
          : { status: failed ? "failed" : "succeeded", stripe_charge_id: object.charge_id };
        h.updates.push({ table: "payment_charge_attempts", payload });
        Object.assign(row, payload);
        return { data: [{ result: "reconciled", status_before: statusBefore }], error: null };
      }
      if (name === "reconcile_card_payment_succeeded") {
        return { data: [{ result: "reconciled", status_before: "pending_stripe" }], error: null };
      }
      // A legacy visit: the billed-payment review flag answers not_billed and the older path runs unchanged.
      if (name === "flag_payment_refund_review") return { data: [{ result: "not_billed" }], error: null };
      throw new Tripwire(`unexpected rpc ${name}`);
    },
  }),
}));

const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");
const { refundPaymentChargeAttempt } = await import("@/lib/billing/payment-refund");
const {
  handlePaymentIntentSucceeded,
  handlePaymentIntentPaymentFailed,
  handleChargeRefunded,
} = await import("@/lib/billing/payment-webhook-reconciliation");

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";
const PI_ID = "pi_ccy_0001";
const CHARGE_ID = "ch_ccy_0001";
const AMOUNT = 15000;

function attemptRow(currency: "cad" | "usd", over: Record<string, unknown> = {}) {
  return {
    id: ATTEMPT,
    studio_id: STUDIO,
    client_id: CLIENT,
    charge_reason: "session_payment",
    session_id: "sess-1",
    appointment_id: "appt-1",
    amount_cents: AMOUNT,
    currency,
    status: "ready",
    stripe_livemode: false,
    client_payment_method_id: "cpm-1",
    card_authorization_signature_id: "sig-1",
    stripe_account_id: "acct_test",
    stripe_customer_id: "cus_test",
    stripe_payment_method_id: "pm_test",
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    stripe_idempotency_key: null,
    charged_at: null,
    refund_status: null,
    refund_amount_cents: null,
    refunded_at: null,
    stripe_refund_id: null,
    stripe_refund_status: null,
    stripe_refund_event_created: null,
    stripe_refund_event_id: null,
    updated_at: "2026-08-01T00:00:00.000Z",
    ...over,
  };
}

function claimFor(currency: "cad" | "usd", over: Record<string, unknown> = {}) {
  return {
    result: "claimed",
    attempt_id: ATTEMPT,
    studio_id: STUDIO,
    client_id: CLIENT,
    session_id: "sess-1",
    appointment_id: "appt-1",
    charge_reason: "session_payment",
    amount_cents: AMOUNT,
    currency,
    client_payment_method_id: "cpm-1",
    card_authorization_signature_id: "sig-1",
    stripe_account_id: "acct_test",
    stripe_customer_id: "cus_test",
    stripe_payment_method_id: "pm_test",
    stripe_payment_intent_id: null,
    stripe_idempotency_key: "idem-1",
    status_before_claim: "ready",
    updated_at: new Date().toISOString(),
    ...over,
  };
}

function seedLineage(currency: "cad" | "usd") {
  h.rows = {
    payment_charge_attempts: attemptRow(currency),
    client_payment_methods: {
      id: "cpm-1",
      studio_id: STUDIO,
      client_id: CLIENT,
      status: "active",
      stripe_livemode: false,
      stripe_account_id: "acct_test",
      stripe_customer_id: "cus_test",
      stripe_payment_method_id: "pm_test",
      card_authorization_signature_id: "sig-1",
    },
    studio_payment_settings: { stripe_account_status: "enabled", stripe_charges_enabled: true, stripe_account_id: "acct_test", stripe_livemode: false, stripe_account_country: currency === "usd" ? "US" : "CA", stripe_account_country_conflict: null },
    studio_payment_jurisdictions: { payment_country: currency === "usd" ? "US" : "CA", payment_currency: currency },
    client_stripe_customers: { stripe_customer_id: "cus_test" },
    practitioners: { role: "owner" },
  };
}

const charge = () =>
  runSessionPaymentCharge({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: OWNER });

const succeededWrites = () =>
  h.updates.filter(
    (u) => u.table === "payment_charge_attempts" && u.payload.status === "succeeded",
  );
const critical = (event: string) =>
  h.alerts.filter((a) => a.severity === "critical" && a.event === event);

beforeEach(() => {
  h.livemode = false;
  h.seamArgs = [];
  h.seamBoundAccount = null;
  h.rows = {};
  h.updates = [];
  h.rpcCalls = [];
  h.boundObjects = [];
  h.updateAttempts = [];
  h.afterRetrieve = null;
  h.afterClaim = null;
  h.recheckReadError = false;
  h.readErrors = [];
  h.reads = [];
  h.alerts = [];
  h.alertThrows = false;
  h.refundObservationFailure = null;
  h.stripeCalls = [];
  h.claim = {};
  h.pi = {};
  h.createError = null;
  h.cancelStatus = "canceled";
  h.failedWriteZero = false;
  h.pendingWriteZero = false;
  h.refund = {};
});

// ---------------------------------------------------------------------------
// 1. The synchronous charge
// ---------------------------------------------------------------------------
describe("synchronous charge: a succeeded PI is recorded only for the prepared money", () => {
  it.each(["cad", "usd"] as const)(
    "%s: matching amount and currency is recorded as succeeded (control)",
    async (currency) => {
      seedLineage(currency);
      h.claim = claimFor(currency);
      h.pi = { id: PI_ID, status: "succeeded", amount: AMOUNT, currency, latest_charge: CHARGE_ID };

      const result = await charge();

      expect(result).toMatchObject({ ok: true, outcome: "succeeded", stripePaymentIntentId: PI_ID });
      expect(succeededWrites()).toHaveLength(1);
      expect(h.alerts.filter((a) => a.severity === "critical")).toEqual([]);
    },
  );

  it.each([
    ["a USD PI on a CAD attempt", "cad", { amount: AMOUNT, currency: "usd" }, ["currency_mismatch"]],
    ["a CAD PI on a USD attempt", "usd", { amount: AMOUNT, currency: "cad" }, ["currency_mismatch"]],
    ["a different amount", "cad", { amount: AMOUNT + 1, currency: "cad" }, ["amount_mismatch"]],
    ["no stated money at all", "usd", {}, ["amount_unreadable", "currency_unreadable"]],
  ] as const)(
    "%s: nothing is recorded, the row stays pending, a critical alert names it",
    async (_label, rowCurrency, piMoney, mismatches) => {
      seedLineage(rowCurrency);
      h.claim = claimFor(rowCurrency);
      h.pi = { id: PI_ID, status: "succeeded", latest_charge: CHARGE_ID, ...piMoney };

      const result = await charge();

      expect(result).toMatchObject({
        ok: false,
        outcome: "needs_manual_review",
        stripePaymentIntentId: PI_ID,
        attemptId: ATTEMPT,
      });
      expect(succeededWrites()).toEqual([]);
      const [alert] = critical("session_payment_provider_money_mismatch");
      expect(alert).toBeDefined();
      expect(alert.details).toMatchObject({
        attempt_id: ATTEMPT,
        money_mismatches: mismatches,
        prepared_amount_cents: AMOUNT,
        prepared_currency: rowCurrency,
      });
    },
  );

  it("the reconcile re-read applies the same rule to a retrieved PI", async () => {
    seedLineage("usd");
    h.claim = claimFor("usd", {
      result: "already_pending",
      stripe_payment_intent_id: PI_ID,
    });
    h.pi = { id: PI_ID, status: "succeeded", amount: AMOUNT, currency: "cad", latest_charge: CHARGE_ID };

    const result = await charge();

    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(succeededWrites()).toEqual([]);
    expect(critical("session_payment_provider_money_mismatch")).toHaveLength(1);
  });

  it("…and still records a retrieved PI whose money matches (control)", async () => {
    seedLineage("usd");
    h.claim = claimFor("usd", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: PI_ID, status: "succeeded", amount: AMOUNT, currency: "usd", latest_charge: CHARGE_ID };

    const result = await charge();

    expect(result).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(succeededWrites()).toHaveLength(1);
  });

  it("the PI is created with the ROW's amount and currency, never another", async () => {
    seedLineage("usd");
    h.claim = claimFor("usd");
    const seen: Array<Record<string, unknown>> = [];
    const original = fakeStripe.paymentIntents.create;
    fakeStripe.paymentIntents.create = (async (params: Record<string, unknown>) => {
      seen.push(params);
      return { id: PI_ID, status: "succeeded", amount: AMOUNT, currency: "usd", latest_charge: CHARGE_ID };
    }) as never;
    try {
      await charge();
    } finally {
      fakeStripe.paymentIntents.create = original;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ amount: AMOUNT, currency: "usd" });
  });
});

// ---------------------------------------------------------------------------
// 1b. Codex P1 4253998912: MONEY FIRST, STATUS SECOND — every status, both paths
// ---------------------------------------------------------------------------
// A PaymentIntent whose money is not the prepared attempt's must not drive ANY
// status branch: no `succeeded` write, no requires_action CANCELLATION, no
// `failed` write. The row stays pending_stripe and a person is told. Matching
// intents take exactly their old paths (controls).
describe("money is checked before any status branch (P1 4253998912)", () => {
  const attemptWrites = () => h.updates.filter((u) => u.table === "payment_charge_attempts");
  const failedWrites = () => attemptWrites().filter((u) => u.payload.status === "failed");
  const cancels = () => h.stripeCalls.filter((c) => c === "pi_cancel");

  // The reconcile path re-reads a PI already bound to a pending row; the
  // synchronous path receives the PI from create (an idempotent replay
  // returns whatever Stripe holds for the key).
  const PATHS = {
    reconcile: (currency: "cad" | "usd") =>
      claimFor(currency, { result: "already_pending", stripe_payment_intent_id: PI_ID }),
    create: (currency: "cad" | "usd") => claimFor(currency),
  } as const;
  const STATUSES = ["succeeded", "requires_action", "requires_payment_method", "processing", "canceled"] as const;

  for (const [path, claim] of Object.entries(PATHS)) {
    it.each(STATUSES)(`${path}: a mismatched %s intent writes nothing and cancels nothing`, async (status) => {
      seedLineage("usd");
      h.claim = claim("usd");
      h.pi = { id: PI_ID, status, amount: AMOUNT, currency: "cad", latest_charge: CHARGE_ID };

      const result = await charge();

      expect(result).toMatchObject({
        ok: false,
        outcome: "needs_manual_review",
        stripePaymentIntentId: PI_ID,
        attemptId: ATTEMPT,
      });
      expect(cancels()).toEqual([]);
      expect(attemptWrites()).toEqual([]);
      const [alert] = critical("session_payment_provider_money_mismatch");
      expect(alert?.details).toMatchObject({
        attempt_id: ATTEMPT,
        attempted_status: status,
        money_mismatches: ["currency_mismatch"],
      });
    });

    it(`${path}: a different AMOUNT on a requires_action intent is not cancelled either`, async () => {
      seedLineage("cad");
      h.claim = claim("cad");
      h.pi = { id: PI_ID, status: "requires_action", amount: AMOUNT + 500, currency: "cad" };

      const result = await charge();

      expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
      expect(cancels()).toEqual([]);
      expect(attemptWrites()).toEqual([]);
    });

    it(`${path}: an intent with no readable money is refused before any branch`, async () => {
      seedLineage("usd");
      h.claim = claim("usd");
      h.pi = { id: PI_ID, status: "requires_payment_method" };

      const result = await charge();

      expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
      expect(attemptWrites()).toEqual([]);
      expect(critical("session_payment_provider_money_mismatch")[0]?.details).toMatchObject({
        money_mismatches: ["amount_unreadable", "currency_unreadable"],
      });
    });

    // ----- MATCHING CONTROLS: the old behaviour, unchanged -----
    it(`${path} CONTROL: a same-money requires_action intent is still cancelled and recorded failed`, async () => {
      seedLineage("usd");
      h.claim = claim("usd");
      h.pi = { id: PI_ID, status: "requires_action", amount: AMOUNT, currency: "usd" };

      const result = await charge();

      expect(cancels()).toEqual(["pi_cancel"]);
      expect(failedWrites()).toHaveLength(1);
      expect(result.ok).toBe(false);
      expect(critical("session_payment_provider_money_mismatch")).toEqual([]);
    });

    it(`${path} CONTROL: a same-money requires_payment_method intent remains pending, not cancelled`, async () => {
      seedLineage("cad");
      h.claim = claim("cad");
      h.pi = {
        id: PI_ID,
        status: "requires_payment_method",
        amount: AMOUNT,
        currency: "cad",
        last_payment_error: { code: "card_declined", message: "Your card was declined." },
      };

      const result = await charge();

      expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review", stripePaymentIntentId: PI_ID });
      expect(cancels()).toEqual([]);
      expect(failedWrites()).toHaveLength(0);
      expect(critical("session_payment_provider_money_mismatch")).toEqual([]);
    });

    it(`${path} CONTROL: a same-money succeeded intent is recorded succeeded`, async () => {
      seedLineage("usd");
      h.claim = claim("usd");
      h.pi = { id: PI_ID, status: "succeeded", amount: AMOUNT, currency: "usd", latest_charge: CHARGE_ID };

      const result = await charge();

      expect(result).toMatchObject({ ok: true, outcome: "succeeded" });
      expect(succeededWrites()).toHaveLength(1);
      expect(cancels()).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------
// 2. The refund
// ---------------------------------------------------------------------------
describe("refund: Stripe's refund is recorded only when it is the claimed refund", () => {
  function seedSucceeded(currency: "cad" | "usd") {
    seedLineage(currency);
    h.rows.payment_charge_attempts = attemptRow(currency, {
      status: "succeeded",
      stripe_payment_intent_id: PI_ID,
      stripe_charge_id: CHARGE_ID,
      charged_at: "2026-10-01T00:00:00.000Z",
    });
  }
  const refundSucceededWrites = () =>
    h.updates.filter((u) => u.payload.refund_status === "succeeded");
  const refund = () =>
    refundPaymentChargeAttempt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: OWNER });

  it.each(["cad", "usd"] as const)("%s: a matching refund is recorded (control)", async (currency) => {
    seedSucceeded(currency);
    h.refund = { id: "re_1", status: "succeeded", amount: AMOUNT, currency, charge: CHARGE_ID, payment_intent: PI_ID };

    const result = await refund();

    expect(result).toMatchObject({ ok: true, outcome: "succeeded", refundAmountCents: AMOUNT });
    expect(refundSucceededWrites()).toHaveLength(1);
  });

  // The SDK can expand charge/payment_intent; only their original IDs bind
  // a successful refund to this attempt. Matching money is insufficient.
  for (const currency of ["cad", "usd"] as const) {
    it(`${currency}: matching expanded charge and intent bind to the original (control)`, async () => {
      seedSucceeded(currency);
      h.refund = { id: "re_1", status: "succeeded", amount: AMOUNT, currency,
        charge: { id: CHARGE_ID }, payment_intent: { id: PI_ID } };
      expect(await refund()).toMatchObject({ ok: true, outcome: "succeeded" });
      expect(refundSucceededWrites()).toHaveLength(1);
      expect(h.stripeCalls).toEqual(["refund_create"]);
    });
    it.each([
      ["missing refund ID", { id: undefined }],
      ["null refund ID", { id: null }],
      ["blank refund ID", { id: "  " }],
      ["non-string refund ID", { id: 7 }],
      ["missing charge", { charge: undefined }],
      ["null charge", { charge: null }],
      ["wrong charge", { charge: "ch_foreign" }],
      ["expanded wrong charge", { charge: { id: "ch_foreign" } }],
      ["expanded malformed charge", { charge: { id: 7 } }],
      ["missing known intent", { payment_intent: undefined }],
      ["null known intent", { payment_intent: null }],
      ["wrong known intent", { payment_intent: "pi_foreign" }],
      ["expanded wrong intent", { payment_intent: { id: "pi_foreign" } }],
      ["expanded malformed intent", { payment_intent: { id: 7 } }],
    ])(`${currency}: %s cannot complete a matching-money succeeded refund`, async (_label, override) => {
      seedSucceeded(currency);
      h.refund = { id: "re_1", status: "succeeded", amount: AMOUNT, currency,
        charge: CHARGE_ID, payment_intent: PI_ID, ...(override as Record<string, unknown>) };
      const result = await refund();
      expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
      expect(h.stripeCalls).toEqual(["refund_create"]);
      expect(refundSucceededWrites()).toEqual([]);
      expect(h.updates.filter((u) => u.payload.refund_status === "pending_stripe")).toHaveLength(1);
      expect(h.updates.some((u) => u.payload.refund_status === "failed")).toBe(false);
      expect(critical("payment_refund_provider_money_mismatch")).toEqual([]);
    });
  }

  it.each(["cad", "usd"] as const)("%s: a legacy row without an original intent never adopts the refund's intent", async (currency) => {
    seedSucceeded(currency);
    (h.rows.payment_charge_attempts as Record<string, unknown>).stripe_payment_intent_id = null;
    h.refund = { id: "re_1", status: "succeeded", amount: AMOUNT, currency,
      charge: CHARGE_ID, payment_intent: PI_ID };
    expect(await refund()).toMatchObject({ ok: false, outcome: "missing_payment_intent_id" });
    expect(h.stripeCalls).toEqual([]);
    expect(refundSucceededWrites()).toEqual([]);
    expect(h.updates).toEqual([]);
  });
  it.each(["stripe_charge_id", "stripe_payment_intent_id"])("blank known original %s is never treated as verified identity", async (field) => {
    seedSucceeded("cad");
    (h.rows.payment_charge_attempts as Record<string, unknown>)[field] = "  ";
    h.refund = { id: "re_1", status: "succeeded", amount: AMOUNT, currency: "cad",
      charge: field === "stripe_charge_id" ? "  " : CHARGE_ID,
      payment_intent: field === "stripe_payment_intent_id" ? "  " : PI_ID };
    expect(await refund()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["refund_create"]);
    expect(refundSucceededWrites()).toEqual([]);
    expect(h.updates.filter((u) => u.payload.refund_status === "pending_stripe")).toHaveLength(1);
  });

  it("a throwing identity diagnostic cannot complete or rearm a mismatched refund", async () => {
    seedSucceeded("cad");
    h.refund = { id: "re_1", status: "succeeded", amount: AMOUNT, currency: "cad",
      charge: "ch_foreign", payment_intent: PI_ID };
    h.alertThrows = true;
    expect(await refund()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["refund_create"]);
    expect(refundSucceededWrites()).toEqual([]);
    expect(h.updates.filter((u) => u.payload.refund_status === "pending_stripe")).toHaveLength(1);
  });

  // Matching money is not proof that the refund has actually succeeded.
  // Exercise the real writer; keep both currency success controls above.
  for (const currency of ["cad", "usd"] as const) {
    it.each(["pending", "requires_action", "failed", "canceled", undefined])(
      `${currency}: refund status %s never becomes a succeeded ledger outcome`, async (status) => {
        seedSucceeded(currency);
        h.refund = {
          id: "re_synthetic_unresolved", amount: AMOUNT, currency, charge: CHARGE_ID, payment_intent: PI_ID,
          ...(status === undefined ? {} : { status }),
        };
        const result = await refund();
        expect(result).toMatchObject({ ok: false, outcome: status === "failed" || status === "canceled" ? "failed" : "needs_manual_review" });
        expect(h.stripeCalls).toEqual(["refund_create"]);
        expect(refundSucceededWrites()).toEqual([]);
        expect(h.updates.filter((u) => u.payload.refund_status === "pending_stripe")).toHaveLength(status === "pending" || status === "requires_action" ? 2 : 1);
        expect(h.updates.some((u) => u.payload.refund_status === "failed")).toBe(status === "failed" || status === "canceled");
        expect(critical("payment_refund_provider_money_mismatch")).toEqual([]);
      },
    );
  }

  it("a pending status observation retains manual review and one refund call even with a failing diagnostic sink", async () => {
    seedSucceeded("cad");
    h.refund = { id: "re_synthetic_unresolved", status: "pending", amount: AMOUNT, currency: "cad", charge: CHARGE_ID, payment_intent: PI_ID };
    h.alertThrows = true;
    const result = await refund();
    expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["refund_create"]);
    expect(refundSucceededWrites()).toEqual([]);
    expect(h.updates.filter((u) => u.payload.refund_status === "pending_stripe")).toHaveLength(2);
    expect(h.updates.some((u) => u.payload.refund_status === "failed")).toBe(false);
    expect(h.boundObjects).toContainEqual(expect.objectContaining({ refund_status: "pending", refund_id: "re_synthetic_unresolved" }));
  });

  // Preserve the deployed D1 diagnostic-failure invariant on the actual
  // 239/240 bound-observation refusal path. A healthy diagnostic control proves
  // the new event is reached; throwing it may not change the business result.
  for (const currency of ["cad", "usd"] as const) {
    for (const failure of ["rpc_error", "refused"] as const) {
      for (const throws of [false, true]) {
        it(`${currency}: ${failure} observation with ${throws ? "throwing" : "healthy"} diagnostic retains pending/manual review and one refund call`, async () => {
          seedSucceeded(currency);
          h.refund = { id: "re_synthetic_unresolved", status: "pending", amount: AMOUNT, currency,
            charge: CHARGE_ID, payment_intent: PI_ID };
          h.refundObservationFailure = failure;
          h.alertThrows = throws;
          const result = await refund();
          expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
          expect(h.stripeCalls).toEqual(["refund_create"]);
          expect(refundSucceededWrites()).toEqual([]);
          expect(h.updates.filter((u) => u.payload.refund_status === "pending_stripe")).toHaveLength(1);
          expect(h.updates.some((u) => u.payload.refund_status === "failed")).toBe(false);
          expect(critical("payment_refund_outcome_write_refused")).toHaveLength(1);
          expect(h.rpcCalls.filter(name => name === "reconcile_bound_payment_event")).toHaveLength(1);
          expect(h.boundObjects).toEqual([expect.objectContaining({ evidence_kind: "action_response",
            customer_id: "cus_test", payment_intent_id: PI_ID, charge_id: CHARGE_ID,
            amount_cents: AMOUNT, currency, refund_id: "re_synthetic_unresolved",
            refund_status: "pending", refund_amount_cents: AMOUNT, refund_currency: currency,
            refund_charge_id: CHARGE_ID })]);
          expect(h.rows.payment_charge_attempts).toMatchObject({ id: ATTEMPT, studio_id: STUDIO,
            client_id: CLIENT, stripe_livemode: false, stripe_account_id: "acct_test",
            stripe_customer_id: "cus_test", stripe_payment_intent_id: PI_ID, stripe_charge_id: CHARGE_ID,
            amount_cents: AMOUNT, currency, status: "succeeded", refund_status: "pending_stripe",
            stripe_refund_id: null, refunded_at: null });
        });
      }
    }
  }

  it.each([
    ["in another currency", { amount: AMOUNT, currency: "cad" }, "usd"],
    ["for another amount", { amount: AMOUNT - 100, currency: "usd" }, "usd"],
    ["stating no money", {}, "cad"],
  ] as const)("a refund %s is NOT recorded; it stays pending for review", async (_l, money, rowCurrency) => {
    seedSucceeded(rowCurrency);
    h.refund = { id: "re_1", status: "succeeded", charge: CHARGE_ID, payment_intent: PI_ID, ...money };

    const result = await refund();

    expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    // The claim (pending_stripe) was written; the success never was.
    expect(h.updates.some((u) => u.payload.refund_status === "pending_stripe")).toBe(true);
    expect(refundSucceededWrites()).toEqual([]);
    expect(critical("payment_refund_provider_money_mismatch")).toHaveLength(1);
  });
});

// PAY-004: only provider terminal truth may retire a prepared payment attempt.
describe("PAY-004 nonterminal PaymentIntents", () => {
  const paths = ["create", "retrieve"] as const;
  for (const path of paths) {
    it.each(["processing", "requires_capture", "requires_confirmation", "requires_payment_method"])(`${path} %s stays pending with its original PI id`, async (status) => {
      seedLineage("cad");
      h.claim = claimFor("cad", path === "retrieve" ? { result: "already_pending", stripe_payment_intent_id: PI_ID } : {});
      h.pi = { id: PI_ID, status, amount: AMOUNT, currency: "cad" };
      const result = await charge();
      expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
      expect(h.updates.filter((write) => write.payload.status === "failed")).toEqual([]);
      expect(h.updates.some((write) => write.payload.stripe_payment_intent_id === PI_ID)).toBe(true);
      expect(h.stripeCalls).toEqual([path === "create" ? "pi_create" : "pi_retrieve"]);
    });
  }
  it("does not call a successful cancel response terminal unless its actual status is canceled", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad");
    h.pi = { id: PI_ID, status: "requires_action", amount: AMOUNT, currency: "cad" };
    h.cancelStatus = "processing";
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.updates.filter((write) => write.payload.status === "failed")).toEqual([]);
    expect(h.stripeCalls).toEqual(["pi_create", "pi_cancel"]);
  });
  it("does not report terminal failure when the canceled-state write matched no row", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad");
    h.pi = { id: PI_ID, status: "requires_action", amount: AMOUNT, currency: "cad" };
    h.failedWriteZero = true;
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["pi_create", "pi_cancel"]);
    expect(critical("session_payment_failed_write_zero_rows")).toHaveLength(1);
  });
  it("the next execution retrieves the retained intent instead of creating another", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad");
    h.pi = { id: PI_ID, status: "processing", amount: AMOUNT, currency: "cad" };
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    const retained = h.updates.find((write) => write.payload.stripe_payment_intent_id === PI_ID);
    expect(retained?.payload).toMatchObject({ stripe_payment_intent_id: PI_ID, stripe_status: "processing" });
    h.rows.payment_charge_attempts = attemptRow("cad", { status: "pending_stripe", ...retained!.payload });
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: retained!.payload.stripe_payment_intent_id });
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["pi_create", "pi_retrieve"]);
    expect(h.updates.filter((write) => write.payload.status === "failed")).toEqual([]);
  });
  it("HON-90 C2: the reconcile call passes the attempt row's OWN account and mode to the Stripe seam (never the deployment's)", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: PI_ID, status: "processing", amount: AMOUNT, currency: "cad" };
    await charge();
    const reconcile = h.seamArgs.find((a) => a[1] === "existing_account");
    expect(reconcile).toEqual([STUDIO, "existing_account", { accountId: "acct_test", livemode: false }]);
  });
  it("HON-90 C2: a reconcile whose attempt is not the studio's current account is refused closed: no retrieve, no write, manual review", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: PI_ID, status: "succeeded", amount: AMOUNT, currency: "cad" };
    h.seamBoundAccount = "acct_reconnected"; // the studio has since reconnected: its current account is not the attempt's
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review", attemptId: ATTEMPT });
    expect(h.stripeCalls).not.toContain("pi_retrieve");
    expect(h.updates.filter((u) => u.table === "payment_charge_attempts" && (u.payload.status === "succeeded" || u.payload.status === "failed"))).toEqual([]);
  });
  it("does not cancel when the pending identity write was refused", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad");
    h.pi = { id: PI_ID, status: "requires_action", amount: AMOUNT, currency: "cad" };
    h.pendingWriteZero = true;
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["pi_create"]);
    expect(critical("session_payment_nonterminal_write_refused")).toHaveLength(1);
  });
  it("does not cancel a retrieved intent whose ID differs from the pending claim", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: "pi_other", status: "requires_action", amount: AMOUNT, currency: "cad" };
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect(h.updates.filter((write) => write.payload.status === "failed")).toEqual([]);
    expect(critical("session_payment_provider_identity_mismatch")).toHaveLength(1);
  });
  it("a definitive SDK error with a still-actionable intent does not falsely retire it", async () => {
    seedLineage("cad");
    h.claim = claimFor("cad");
    h.createError = Object.assign(new Stripe.errors.StripeCardError({ type: "card_error", code: "authentication_required", message: "synthetic authentication" }),
      { payment_intent: { id: PI_ID, status: "requires_action" } });
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.updates.filter((write) => write.payload.status === "failed")).toEqual([]);
    expect(h.stripeCalls).toEqual(["pi_create"]);
  });
});

describe("PRIVACY PAY-004 retrieved identity across terminal branches", () => {
  it.each(["canceled", "succeeded"])("a matching %s retrieval still finalizes under its original-ID predicate", async (status) => {
    seedLineage("cad");
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: PI_ID, status, amount: AMOUNT, currency: "cad", latest_charge: CHARGE_ID };
    const result = await charge();
    expect(result).toMatchObject(status === "succeeded" ? { ok: true, outcome: "succeeded" } : { ok: false, outcome: "failed" });
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect(h.updateAttempts[0]?.matched).toBe(true);
    expect(h.updateAttempts[0]?.filters).toContainEqual({ column: "stripe_payment_intent_id", value: PI_ID });
    expect((h.rows.payment_charge_attempts as Record<string, unknown>).stripe_payment_intent_id).toBe(PI_ID);
  });
  it.each(["canceled", "succeeded"])("wrong retrieved ID with %s cannot write or cancel", async (status) => {
    seedLineage("cad");
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: "pi_other", status, amount: AMOUNT, currency: "cad", latest_charge: CHARGE_ID };
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.updates).toEqual([]);
    expect(h.updateAttempts).toEqual([]);
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect((h.rows.payment_charge_attempts as Record<string, unknown>).stripe_payment_intent_id).toBe(PI_ID);
  });
  it.each(["canceled", "succeeded"])("a concurrent identity replacement after matching %s retrieval cannot be overwritten", async (status) => {
    seedLineage("cad");
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: PI_ID, status, amount: AMOUNT, currency: "cad", latest_charge: CHARGE_ID };
    h.afterRetrieve = () => { (h.rows.payment_charge_attempts as Record<string, unknown>).stripe_payment_intent_id = "pi_concurrent"; };
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.updates).toEqual([]);
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect((h.rows.payment_charge_attempts as Record<string, unknown>).stripe_payment_intent_id).toBe("pi_concurrent");
    expect(h.updateAttempts[0]?.matched).toBe(false);
    expect(h.updateAttempts[0]?.filters).toContainEqual({ column: "stripe_payment_intent_id", value: PI_ID });
  });
});

// ---------------------------------------------------------------------------
// 3. The webhooks
// ---------------------------------------------------------------------------
function event(type: string, object: Record<string, unknown>): Stripe.Event {
  return { id: "evt_1", created: 1770000000, type, account: "acct_test", livemode: false, data: { object: { customer: "cus_test", ...(type.startsWith("charge.") ? { payment_intent: PI_ID } : {}), ...(type === "payment_intent.payment_failed" ? { status: "requires_payment_method" } : {}), ...object } } } as unknown as Stripe.Event;
}
const META = {
  hone_payment_charge_attempt_id: ATTEMPT,
  hone_studio_id: STUDIO,
  hone_client_id: CLIENT,
  hone_charge_reason: "session_payment",
};
const CTX = { studioId: STUDIO, stripeAccountId: "acct_test", livemode: false };

describe("payment_intent.succeeded webhook", () => {
  it.each(["cad", "usd"] as const)("%s: matching money reconciles (control)", async (currency) => {
    h.rows = { payment_charge_attempts: attemptRow(currency, { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    const out = await handlePaymentIntentSucceeded(
      event("payment_intent.succeeded", {
        id: PI_ID,
        amount: AMOUNT,
        currency,
        latest_charge: CHARGE_ID,
        metadata: META,
      }),
      CTX,
    );
    expect(h.rpcCalls).toContain("reconcile_bound_payment_event");
    expect(out.reconciledFromStatus).toBe("pending_stripe");
  });

  it("different money: no command, no write, a critical alert", async () => {
    h.rows = { payment_charge_attempts: attemptRow("usd", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    const out = await handlePaymentIntentSucceeded(
      event("payment_intent.succeeded", {
        id: PI_ID,
        amount: AMOUNT,
        currency: "cad",
        latest_charge: CHARGE_ID,
        metadata: META,
      }),
      CTX,
    );
    expect(out.moneyMismatch).toBe(true);
    expect(h.rpcCalls).toEqual([]);
    expect(h.updates).toEqual([]);
    const [alert] = critical("stripe_webhook_money_mismatch");
    expect(alert.details).toMatchObject({
      target_event: "payment_intent.succeeded",
      money_mismatches: ["currency_mismatch"],
    });
  });

  it("an already-succeeded row does not borrow a charge id from different money", async () => {
    h.rows = {
      payment_charge_attempts: attemptRow("cad", { status: "succeeded", stripe_payment_intent_id: PI_ID, stripe_charge_id: null }),
    };
    const out = await handlePaymentIntentSucceeded(
      event("payment_intent.succeeded", {
        id: PI_ID,
        amount: 999,
        currency: "cad",
        latest_charge: CHARGE_ID,
        metadata: META,
      }),
      CTX,
    );
    expect(out.moneyMismatch).toBe(true);
    expect(h.updates).toEqual([]);
  });
});

describe("payment_intent.payment_failed webhook", () => {
  it("matching money still flips pending_stripe to failed (control)", async () => {
    h.rows = { payment_charge_attempts: attemptRow("usd", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    const out = await handlePaymentIntentPaymentFailed(
      event("payment_intent.payment_failed", {
        id: PI_ID,
        amount: AMOUNT,
        currency: "usd",
        metadata: META,
        last_payment_error: { type: "card_error", code: "card_declined", message: "declined" },
      }),
      CTX,
    );
    expect(out.reconciledFromStatus).toBe("pending_stripe");
    expect(h.updates.filter((u) => u.payload.status === "failed")).toHaveLength(1);
  });

  it("different money never retires the prepared attempt", async () => {
    h.rows = { payment_charge_attempts: attemptRow("usd", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    const out = await handlePaymentIntentPaymentFailed(
      event("payment_intent.payment_failed", {
        id: PI_ID,
        amount: AMOUNT,
        currency: "cad",
        metadata: META,
        last_payment_error: { type: "card_error", code: "card_declined", message: "declined" },
      }),
      CTX,
    );
    expect(out.moneyMismatch).toBe(true);
    expect(h.updates).toEqual([]);
    expect(critical("stripe_webhook_money_mismatch")).toHaveLength(1);
  });
});

describe("charge.refunded webhook", () => {
  function refundedCharge(money: Record<string, unknown>) {
    return event("charge.refunded", {
      id: CHARGE_ID,
      refunded: true,
      amount_refunded: money.amount,
      refunds: { data: [{ id: "re_1", status: "succeeded", charge: CHARGE_ID, payment_intent: PI_ID, amount: money.amount, currency: money.currency }] },
      metadata: META,
      ...money,
    });
  }

  it.each(["cad", "usd"] as const)(
    "%s: a full refund of the prepared charge reconciles (control)",
    async (currency) => {
      h.rows = {
        payment_charge_attempts: attemptRow(currency, {
          status: "succeeded", stripe_payment_intent_id: PI_ID,
          stripe_charge_id: CHARGE_ID,
        }),
      };
      const out = await handleChargeRefunded(refundedCharge({ amount: AMOUNT, currency }), CTX);
      expect(out.outOfBandReconciled).toBe(true);
      expect(h.updates.filter((u) => u.payload.refund_status === "succeeded")).toHaveLength(1);
    },
  );

  it("a refunded charge in another currency is not this payment's refund", async () => {
    h.rows = {
      payment_charge_attempts: attemptRow("cad", {
        status: "succeeded", stripe_payment_intent_id: PI_ID,
        stripe_charge_id: CHARGE_ID,
      }),
    };
    const out = await handleChargeRefunded(
      refundedCharge({ amount: AMOUNT, currency: "usd" }),
      CTX,
    );
    expect(out.moneyMismatch).toBe(true);
    expect(h.updates).toEqual([]);
    const [alert] = critical("stripe_webhook_money_mismatch");
    expect(alert.details).toMatchObject({
      target_event: "charge.refunded",
      stripe_charge_id: CHARGE_ID,
    });
  });

  it("a charge of a different amount is caught before the partial/full decision", async () => {
    h.rows = {
      payment_charge_attempts: attemptRow("cad", {
        status: "succeeded", stripe_payment_intent_id: PI_ID,
        stripe_charge_id: CHARGE_ID,
      }),
    };
    // Stripe's own two numbers agree (a "full" refund of 999), which the
    // partial/full check alone would have accepted as this payment's refund.
    const out = await handleChargeRefunded(refundedCharge({ amount: 999, currency: "cad" }), CTX);
    expect(out.moneyMismatch).toBe(true);
    expect(out.partialRefundIgnored).toBeUndefined();
    expect(h.updates).toEqual([]);
  });
});


// ===========================================================================
// PAY-002 on the GOVERNED path (G3 rehearsal 3; G3-RUNBOOK Block W).
// #1081's app-level containment is deleted on refresh; these are the cases it
// carried that must still hold once 0240 is the authority. The SQL decision is
// 0240's; the fake above models exactly its single-refund branch, and the
// first case pins that model to the migration source.
// ===========================================================================
describe("PAY-002 governed: charge.refunded never completes an unconfirmed refund", () => {
  const succeededWrites = () => h.updates.filter((u) => u.payload.refund_status === "succeeded");
  const heldRow = () => attemptRow("cad", { status: "succeeded", stripe_payment_intent_id: PI_ID,
    stripe_charge_id: CHARGE_ID, refund_status: "pending_stripe", refund_amount_cents: AMOUNT });
  const single = (status: string | undefined) => event("charge.refunded", {
    object: "charge", id: CHARGE_ID, status: "succeeded", paid: true, captured: true,
    amount_captured: AMOUNT, amount: AMOUNT, amount_refunded: AMOUNT, refunded: true,
    livemode: false, currency: "cad", metadata: META,
    refunds: { object: "list", has_more: false, data: [{ object: "refund", id: "re_1", amount: AMOUNT,
      currency: "cad", charge: CHARGE_ID, payment_intent: PI_ID, ...(status ? { status } : {}) }] },
  });

  it("the fake's rule is 0240's: only succeeded maps to completion", () => {
    const sql = readFileSync("supabase/migrations/0240_provider_refund_status.sql", "utf8");
    expect(sql).toMatch(/refund_status=case when v_status='succeeded' then 'succeeded'\s+when v_status in \('failed','canceled'\) then 'failed' else 'pending_stripe' end/);
    expect(sql).toMatch(/v_status not in \('pending','requires_action','succeeded','failed','canceled'\)/);
  });

  for (const status of ["pending", "requires_action"] as const) {
    it(`a held refund is NOT completed by charge.refunded whose refund is ${status}; the status is passed verbatim`, async () => {
      h.rows = { payment_charge_attempts: heldRow() };
      await handleChargeRefunded(single(status), CTX);
      expect(h.boundObjects[0]).toMatchObject({ refund_status: status, refund_id: "re_1" });
      expect(succeededWrites()).toEqual([]);
      expect((h.rows.payment_charge_attempts as Record<string, unknown>).refund_status).toBe("pending_stripe");
    });
    it(`an out-of-band charge.refunded whose refund is ${status} is NOT recorded as succeeded`, async () => {
      h.rows = { payment_charge_attempts: attemptRow("cad", { status: "succeeded", stripe_payment_intent_id: PI_ID, stripe_charge_id: CHARGE_ID }) };
      await handleChargeRefunded(single(status), CTX);
      expect(succeededWrites()).toEqual([]);
    });
  }

  it("the default payload with no refund object does NOT complete a held refund (refused before the command)", async () => {
    h.rows = { payment_charge_attempts: heldRow() };
    const ev = single(undefined);
    delete ((ev.data.object as unknown) as Record<string, unknown>).refunds;
    const out = await handleChargeRefunded(ev, CTX);
    expect(out).toMatchObject({ cumulativeRefundEvidenceRefused: true });
    expect(h.rpcCalls).not.toContain("reconcile_bound_payment_event");
    expect(h.updates).toEqual([]);
  });

  it("control: a refund the provider reports succeeded is completed", async () => {
    h.rows = { payment_charge_attempts: heldRow() };
    await handleChargeRefunded(single("succeeded"), CTX);
    expect(succeededWrites()).toHaveLength(1);
  });
});

describe("PAY004 identical concurrent canceled failure", () => {
  function prepareRace(over: Record<string, unknown> = {}, readError = false) {
    seedLineage("cad");
    h.claim = claimFor("cad", { result: "already_pending", stripe_payment_intent_id: PI_ID });
    h.pi = { id: PI_ID, status: "canceled", amount: AMOUNT, currency: "cad" };
    h.afterRetrieve = () => {
      Object.assign(h.rows.payment_charge_attempts as Record<string, unknown>, {
        status: "failed", stripe_status: "canceled", stripe_payment_intent_id: PI_ID,
        cancelled_at: null, failure_code: "canceled", failed_at: "2026-10-21T04:00:00.000Z", ...over,
      });
      h.recheckReadError = readError;
    };
  }
  it("identical already-persisted terminal row returns failed without critical/manual-review noise", async () => {
    prepareRace();
    expect(await charge()).toMatchObject({ ok: false, outcome: "failed", failureCode: "canceled" });
    expect(h.updates).toEqual([]);
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect(critical("session_payment_failed_write_zero_rows")).toEqual([]);
  });
  it.each([
    { id: "different-attempt" }, { studio_id: "different-studio" }, { client_id: "different-client" },
    { stripe_livemode: true }, { stripe_payment_intent_id: "pi_different" },
    { stripe_account_id: "acct_different" }, { stripe_customer_id: "cus_different" },
    { amount_cents: AMOUNT + 1 }, { currency: "usd" }, { charge_reason: "no_show_fee" },
    { status: "succeeded" }, { stripe_status: "processing" }, { failure_code: "different" },
    { failed_at: null }, { cancelled_at: "2026-10-21T03:00:00Z" },
    { refund_status: "pending_stripe" }, { charged_at: "2026-10-21T03:00:00Z" }, { stripe_charge_id: CHARGE_ID },
  ])("conflicting concurrent terminal evidence stays manual review: %j", async (over) => {
    prepareRace(over);
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(critical("session_payment_failed_write_zero_rows")).toHaveLength(1);
    expect(h.updates).toEqual([]);
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
  });
  it("an unreadable terminal row stays manual review", async () => {
    prepareRace({}, true);
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(critical("session_payment_failed_write_zero_rows")).toHaveLength(1);
    expect(h.updates).toEqual([]);
  });
});


describe("bound PI active-or-unknown failed-event retirement", () => {
  it.each(["requires_action", "requires_confirmation", "processing", "succeeded", undefined])("%s does not permit terminal local failure/new-attempt authority", async (status) => {
    h.rows = { payment_charge_attempts: attemptRow("cad", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    const out = await handlePaymentIntentPaymentFailed(event("payment_intent.payment_failed", {
      id: PI_ID, status, amount: AMOUNT, currency: "cad", metadata: META,
      last_payment_error: { code: "card_declined", message: "synthetic refusal" },
    }), CTX);
    expect(h.rows.payment_charge_attempts).toMatchObject({ status: "pending_stripe", stripe_payment_intent_id: PI_ID });
    expect(h.updates).toEqual([]);
    expect(out.providerOutcomeUnresolved).toBe(true);
    expect(critical("session_payment_needs_manual_review")).toHaveLength(1);
    expect(h.stripeCalls).toEqual([]);
  });
  it("a verified canceled original intent is a terminal control", async () => {
    h.rows = { payment_charge_attempts: attemptRow("cad", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    await handlePaymentIntentPaymentFailed(event("payment_intent.payment_failed", {
      id: PI_ID, status: "canceled", amount: AMOUNT, currency: "cad", metadata: META,
      last_payment_error: { code: "card_declined", message: "synthetic refusal" },
    }), CTX);
    expect(h.rows.payment_charge_attempts).toMatchObject({ status: "failed", stripe_payment_intent_id: PI_ID });
    expect(h.stripeCalls).toEqual([]);
  });
  it("ordinary authenticated card decline finishes the failed attempt without a false manual alert", async () => {
    h.rows = { payment_charge_attempts: attemptRow("cad", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    // What Stripe returns when the cleanup reads the intent back: this attempt's own, awaiting a payment method, nothing received.
    h.pi = { id: PI_ID, status: "requires_payment_method", amount: AMOUNT, currency: "cad", livemode: h.livemode, amount_received: 0, metadata: META };
    await handlePaymentIntentPaymentFailed(event("payment_intent.payment_failed", {
      id: PI_ID, status: "requires_payment_method", amount: AMOUNT, currency: "cad", metadata: META,
      last_payment_error: { type: "card_error", code: "card_declined", message: "synthetic refusal" },
    }), CTX);
    expect(h.rows.payment_charge_attempts).toMatchObject({ status: "failed", stripe_payment_intent_id: PI_ID });
    expect(critical("session_payment_needs_manual_review")).toEqual([]);
    // The original Stripe attempt is then closed: this attempt's own intent is read back and cancelled, nothing else.
    expect(h.stripeCalls).toEqual(["pi_retrieve", "pi_cancel"]);
  });
  it("a cleanup that cannot confirm the cancel fails the event for redelivery AFTER the failed write, and the redelivery runs only the cancel", async () => {
    h.rows = { payment_charge_attempts: attemptRow("cad", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    h.pi = { id: PI_ID, status: "requires_payment_method", amount: AMOUNT, currency: "cad", livemode: h.livemode, amount_received: 0, metadata: META };
    // A fresh event: the cleanup retry window is measured from the event's creation (an old one gives up, see the helper suite).
    const ev = () => ({ ...event("payment_intent.payment_failed", {
      id: PI_ID, status: "requires_payment_method", amount: AMOUNT, currency: "cad", metadata: META,
      last_payment_error: { type: "card_error", code: "card_declined", message: "synthetic refusal" },
    }), created: Math.floor(Date.now() / 1000) }) as Stripe.Event;
    h.cancelStatus = "requires_payment_method"; // Stripe does not confirm the cancel
    const { PaymentDeclineCleanupRetryError } = await import("@/lib/billing/payment-webhook-reconciliation");
    await expect(handlePaymentIntentPaymentFailed(ev(), CTX)).rejects.toBeInstanceOf(PaymentDeclineCleanupRetryError);
    expect(h.rows.payment_charge_attempts).toMatchObject({ status: "failed", stripe_payment_intent_id: PI_ID });
    expect(h.stripeCalls).toEqual(["pi_retrieve", "pi_cancel"]);
    const failedWrites = h.updates.length;
    h.stripeCalls = [];
    h.cancelStatus = "canceled";
    const second = await handlePaymentIntentPaymentFailed(ev(), CTX);
    expect(second).toMatchObject({ alreadyFailed: true, declinedIntentCleanup: "canceled" });
    expect(h.stripeCalls).toEqual(["pi_retrieve", "pi_cancel"]);
    // the failed write was not repeated; only the stored cancel fact was added
    expect(h.updates.length - failedWrites).toBeLessThanOrEqual(1);
    expect(h.rows.payment_charge_attempts).toMatchObject({ status: "failed" });
    // a duplicate after that is a no-op
    h.stripeCalls = [];
    const third = await handlePaymentIntentPaymentFailed(ev(), CTX);
    expect(third).toMatchObject({ alreadyFailed: true });
  });
  it.each([null, { type: "api_error", code: "api_error" }])("requires_payment_method without card-decline evidence (%j) stays unresolved", async (error) => {
    h.rows = { payment_charge_attempts: attemptRow("cad", { status: "pending_stripe", stripe_payment_intent_id: PI_ID }) };
    await handlePaymentIntentPaymentFailed(event("payment_intent.payment_failed", {
      id: PI_ID, status: "requires_payment_method", amount: AMOUNT, currency: "cad", metadata: META, last_payment_error: error,
    }), CTX);
    expect(h.rows.payment_charge_attempts).toMatchObject({ status: "pending_stripe", stripe_payment_intent_id: PI_ID });
    expect(h.updates).toEqual([]);
    expect(critical("session_payment_needs_manual_review")).toHaveLength(1);
    expect(h.stripeCalls).toEqual([]);
  });

  it.each([null, "pi_other"])("ordinary decline cannot retire an unbound or different original (%s)", async (original) => {
    h.rows = { payment_charge_attempts: attemptRow("cad", { status: "pending_stripe", stripe_payment_intent_id: original }) };
    const pending = handlePaymentIntentPaymentFailed(event("payment_intent.payment_failed", {
      id: PI_ID, status: "requires_payment_method", amount: AMOUNT, currency: "cad", metadata: META,
      last_payment_error: { type: "card_error", code: "card_declined" },
    }), CTX);
    if (original === null) {
      const { PaymentOriginalBindingPendingError } = await import("@/lib/billing/payment-webhook-reconciliation");
      await expect(pending).rejects.toBeInstanceOf(PaymentOriginalBindingPendingError);
    } else expect((await pending).identityMismatch).toBe(true);
    expect(h.rows.payment_charge_attempts).toMatchObject({ status: "pending_stripe", stripe_payment_intent_id: original });
    expect(h.updates).toEqual([]);
    expect(critical("stripe_webhook_payment_identity_mismatch")).toHaveLength(original === null ? 0 : 1);
    expect(h.stripeCalls).toEqual([]);
  });

});

describe("PAY002 cumulative full refund evidence", () => {
  function prepare(components?: Array<Record<string, unknown>>, chargeOverrides: Record<string, unknown> = {}, rowOverrides: Record<string, unknown> = {}) {
    h.rows.payment_charge_attempts = attemptRow("usd", { status: "succeeded", stripe_payment_intent_id: PI_ID,
      stripe_charge_id: CHARGE_ID, ...rowOverrides });
    const parts = components ?? [
      { id: "re_part_a", amount: 5000 }, { id: "re_part_b", amount: 10000 },
    ];
    return event("charge.refunded", { object: "charge", id: CHARGE_ID, status: "succeeded", paid: true,
      captured: true, amount_captured: AMOUNT, amount: AMOUNT, amount_refunded: AMOUNT,
      refunded: true, livemode: false, customer: "cus_test", payment_intent: PI_ID, currency: "usd",
      refunds: { object: "list", has_more: false, data: parts.map((part) => ({ object: "refund", status: "succeeded",
        charge: CHARGE_ID, payment_intent: PI_ID, currency: "usd", ...part })) }, ...chargeOverrides });
  }
  it("two successful partials prove full charge total without fabricating one full Refund", async () => {
    const out = await handleChargeRefunded(prepare(), CTX);
    expect(out.outOfBandReconciled).toBe(true);
    expect(h.boundObjects[0]).toMatchObject({ charge_amount_refunded: AMOUNT,
      charge_refund_list_complete: true, refund_id: null, refund_status: null, refund_amount_cents: null,
      charge_refund_components: [{ refund_id: "re_part_a", amount_cents: 5000 }, { refund_id: "re_part_b", amount_cents: 10000 }] });
    const row = h.rows.payment_charge_attempts as Record<string, unknown>;
    expect(row.refund_status).toBe("succeeded");
    expect(row.stripe_refund_id).toBeNull();
    expect(row.stripe_refund_status).toBeNull();
    expect(h.stripeCalls).toEqual([]);
  });
  it.each(["failed", "succeeded"])("existing actual single %s evidence is preserved by separate cumulative completion", async (status) => {
    await handleChargeRefunded(prepare(undefined, {}, { refund_status: status === "failed" ? "failed" : "pending_stripe",
      stripe_refund_id: "re_original", stripe_refund_status: status }), CTX);
    const row = h.rows.payment_charge_attempts as Record<string, unknown>;
    expect(row.refund_status).toBe("succeeded");
    expect(row.stripe_refund_id).toBe("re_original");
    expect(row.stripe_refund_status).toBe(status);
    expect(h.updates[0].payload).not.toHaveProperty("stripe_refund_id");
    expect(h.updates[0].payload).not.toHaveProperty("stripe_refund_status");
  });
  it.each([
    [{ id: "re_same", amount: 5000 }, { id: "re_same", amount: 10000 }],
    [{ id: "re_a", amount: 5000, status: "pending" }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5000, status: "requires_action" }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5000, status: "mystery" }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5000, charge: "ch_other" }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5000, payment_intent: "pi_other" }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5000, currency: "cad" }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5000, customer: "cus_other" }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5000, customer: null }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: Number.MAX_SAFE_INTEGER + 1 }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 5001 }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 4999 }, { id: "re_b", amount: 10000 }],
    [{ id: "re_a", amount: 0 }, { id: "re_b", amount: AMOUNT }],
  ].map((parts) => ({ parts })))("incomplete or contradictory component evidence cannot stamp full refund: %j", async ({ parts }) => {
    const out = await handleChargeRefunded(prepare(parts), CTX);
    expect(out.cumulativeRefundEvidenceRefused).toBe(true);
    expect(h.boundObjects).toEqual([]);
    expect(h.updates).toEqual([]);
    expect(h.stripeCalls).toEqual([]);
  });
  it.each([
    { refunds: { object: "list", has_more: true, data: [] } },
    { refunds: { object: "list", data: [] } },
    { refunds: null }, { object: "not_charge" }, { paid: false },
    { captured: false }, { amount_captured: AMOUNT - 1 }, { livemode: true },
  ])("missing complete/captured charge context refuses: %j", async (over) => {
    const out = await handleChargeRefunded(prepare(undefined, over), CTX);
    expect(out.cumulativeRefundEvidenceRefused).toBe(true);
    expect(h.boundObjects).toEqual([]);
    expect(h.updates).toEqual([]);
  });
});


describe("G1 execution country authority before a new provider intent", () => {
  const settings = () => h.rows.studio_payment_settings as Record<string, unknown>;
  const pending = (piId: string | null) => {
    Object.assign(h.rows.payment_charge_attempts as Record<string, unknown>, {
      status: "pending_stripe", stripe_payment_intent_id: piId,
    });
    h.claim = claimFor("usd", { result: "already_pending", stripe_payment_intent_id: piId,
      updated_at: new Date().toISOString() });
  };
  const refused = async () => {
    const before = { ...(h.rows.payment_charge_attempts as Record<string, unknown>) };
    expect(await charge()).toMatchObject({ ok: false, outcome: "blocked" });
    expect(h.stripeCalls).toEqual([]);
    expect(h.rpcCalls).not.toContain("claim_session_payment_charge_attempt");
    expect(h.updates).toEqual([]);
    expect(h.rows.payment_charge_attempts).toEqual(before);
  };
  beforeEach(() => {
    seedLineage("usd"); h.claim = claimFor("usd");
    h.pi = { id: PI_ID, status: "succeeded", amount: AMOUNT, currency: "usd", latest_charge: CHARGE_ID };
  });
  it("missing jurisdiction remains UNKNOWN and cannot claim or create", async () => {
    delete h.rows.studio_payment_jurisdictions; await refused();
  });
  it("invalid country/currency pair cannot claim or create", async () => {
    h.rows.studio_payment_jurisdictions = { payment_country: "US", payment_currency: "cad" }; await refused();
  });
  it("failed jurisdiction read cannot trust even an accompanying row", async () => {
    h.readErrors = ["studio_payment_jurisdictions"]; await refused();
  });
  it("country mismatch after preparation cannot claim or create", async () => {
    settings().stripe_account_country = "CA"; await refused();
  });
  it("persisted conflict blocks even when the original observation matches", async () => {
    settings().stripe_account_country_conflict = "CA"; await refused();
  });
  it("unobserved US account cannot claim or create", async () => {
    settings().stripe_account_country = null; await refused();
  });
  it("failed settings read cannot trust an accompanying bound row", async () => {
    h.readErrors = ["studio_payment_settings"]; await refused();
  });
  it("healthy verified USD control still creates once with tenant/mode scoped reads", async () => {
    expect(await charge()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.stripeCalls).toEqual(["pi_create"]);
    expect(h.reads).toContainEqual({ table: "studio_payment_jurisdictions", filters: [{ column: "studio_id", value: STUDIO }] });
    expect(h.reads).toContainEqual({ table: "studio_payment_settings", filters: [
      { column: "studio_id", value: STUDIO }, { column: "stripe_livemode", value: false },
      { column: "stripe_account_id", value: "acct_test" },
    ] });
  });
  it.each([false, true])("deployment mode %s uses its own bound account settings", async (livemode) => {
    h.livemode = livemode;
    for (const table of ["payment_charge_attempts", "client_payment_methods", "studio_payment_settings"]) {
      (h.rows[table] as Record<string, unknown>).stripe_livemode = livemode;
    }
    expect(await charge()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.stripeCalls).toEqual(["pi_create"]);
    expect(h.reads).toContainEqual({ table: "studio_payment_settings", filters: [
      { column: "studio_id", value: STUDIO }, { column: "stripe_livemode", value: livemode },
      { column: "stripe_account_id", value: "acct_test" },
    ] });
  });
  it.each([false, true])("deployment mode %s rejects an opposite-mode settings row before claiming", async (livemode) => {
    h.livemode = livemode;
    for (const table of ["payment_charge_attempts", "client_payment_methods"]) {
      (h.rows[table] as Record<string, unknown>).stripe_livemode = livemode;
    }
    settings().stripe_livemode = !livemode;
    const before = { ...(h.rows.payment_charge_attempts as Record<string, unknown>) };
    // Existing lineage defense rejects the opposite mode before the country gate.
    expect(await charge()).toMatchObject({ ok: false, outcome: "lineage_mismatch" });
    expect(h.stripeCalls).toEqual([]);
    expect(h.rpcCalls).not.toContain("claim_session_payment_charge_attempt");
    expect(h.updates).toEqual([]);
    expect(h.rows.payment_charge_attempts).toEqual(before);
    expect(h.reads).toContainEqual({ table: "studio_payment_settings", filters: [
      { column: "studio_id", value: STUDIO }, { column: "stripe_livemode", value: livemode },
    ] });
  });
  it("existing CA legacy observation policy remains chargeable with verified CA/cad", async () => {
    seedLineage("cad"); settings().stripe_account_country = null; h.claim = claimFor("cad");
    h.pi = { id: PI_ID, status: "succeeded", amount: AMOUNT, currency: "cad", latest_charge: CHARGE_ID };
    expect(await charge()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.stripeCalls).toEqual(["pi_create"]);
  });
  it("newly unavailable jurisdiction never hides a bound uncertain intent from reconciliation", async () => {
    pending(PI_ID); delete h.rows.studio_payment_jurisdictions;
    settings().stripe_account_country_conflict = "CA";
    expect(await charge()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect(succeededWrites()).toHaveLength(1);
  });
  it("pending bound nonterminal intent retains EDF uncertainty without replacement create", async () => {
    pending(PI_ID); delete h.rows.studio_payment_jurisdictions; h.pi.status = "processing";
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual(["pi_retrieve"]);
    expect((h.rows.payment_charge_attempts as Record<string, unknown>).status).toBe("pending_stripe");
    expect(succeededWrites()).toEqual([]);
  });
  it("pending no-intent UNKNOWN refuses create and retains the uncertain claim", async () => {
    pending(null); delete h.rows.studio_payment_jurisdictions;
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.stripeCalls).toEqual([]); expect(h.updates).toEqual([]);
    expect((h.rows.payment_charge_attempts as Record<string, unknown>).status).toBe("pending_stripe");
  });
  it("healthy pending no-intent retains EDF same-key create recovery", async () => {
    pending(null);
    expect(await charge()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.stripeCalls).toEqual(["pi_create"]);
  });
  // The pre-claim read is unlocked: record_stripe_account_jurisdiction can land
  // a conflict while the claim runs. The read before create must be fresh on
  // EVERY path, a new ready attempt included.
  const changedDuringClaim = async (change: () => void) => {
    h.afterClaim = change;
    expect(await charge()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.rpcCalls).toContain("claim_session_payment_charge_attempt");
    expect(h.stripeCalls).toEqual([]); expect(h.updates).toEqual([]);
    expect((h.rows.payment_charge_attempts as Record<string, unknown>).status).toBe("pending_stripe");
  };
  it("conflict recorded during a new attempt's claim refuses create and retains the claim", async () => {
    await changedDuringClaim(() => { settings().stripe_account_country_conflict = "CA"; });
  });
  it("jurisdiction lost during a new attempt's claim refuses create and retains the claim", async () => {
    await changedDuringClaim(() => { delete h.rows.studio_payment_jurisdictions; });
  });
  it("a new attempt reads country authority both before and after its claim", async () => {
    expect(await charge()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.reads.filter((r) => r.table === "studio_payment_settings"
      && r.filters.some((f) => f.column === "stripe_account_id"))).toHaveLength(2);
  });
});
