import { beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
vi.mock("@/lib/billing/prepared-charge-expiry", async (actual) => ({ ...(await actual<object>()), isPreparedChargeExpired: () => false, expireStalePreparedCharges: async () => ({ ok: true, expired: 0 }) }));

// Can one session be charged twice? Regression test: red on main before the fix, green after.
//
// THE SEQUENCE.
//   1. Staff run a prepared session payment. The claim moves the attempt to
//      pending_stripe and the runner sends paymentIntents.create under the key
//      `hone:session_payment:<attemptId>:v1`. Stripe executes it (money moves,
//      the PaymentIntent succeeds), but the response is lost. The runner sees a
//      StripeConnectionError, keeps the row pending_stripe and records no intent
//      id. The webhook cannot bind the intent either: while the row is
//      pending_stripe with no intent it defers (PaymentOriginalBindingPendingError).
//   2. Within the 60-minute window staff press Run again. The claim answers
//      already_pending with no intent id, so the runner re-sends under the SAME key.
//   3. Stripe refuses that replay BEFORE its idempotency layer runs: a 401
//      (the API key is not valid) or a 403 (the platform no longer has access to
//      the connected account). Stripe's docs: "we save results only after the
//      execution of an endpoint begins" and "Retries with the same key return the
//      saved response". A request refused at authentication never reaches that
//      saved response, so the refusal says nothing about the original send.
//   4. The runner classifies 401/403 as a definitive refusal and writes the row
//      `failed` (stripe_status null, intent null). For a session_payment that
//      frees every gate that keys on status: the active-attempt unique index
//      (0394), eligibility's blockingStatuses, the card's TERMINAL_RETRY_STATUSES
//      and the split-card capacity in visit_payment_position. A new attempt is a
//      new idempotency key, so once access is restored the client is charged again.
//
// THE PROPERTY. While a PaymentIntent from the first send may exist, the attempt
// must keep holding the session's slot: its status stays ready, pending_stripe or
// succeeded, and the runner never reports a terminal `failed`.
//
// THE STRIPE FAKE keeps an idempotency ledger with Stripe's documented order:
// authentication and authorization first, then a concurrent same-key request (409),
// then the saved result for the key, and only then a new execution. Errors are
// built by stripe-node's own status mapping (`generateV1Error`), so each class is
// the one the SDK raises for that HTTP status. Two controls show the fake is
// faithful: a replay that reaches the ledger returns the original intent, and a
// 409 is not definitive.

const h = vi.hoisted(() => ({
  ledger: new Map<string, Record<string, unknown>>(),
  intentsCreated: [] as string[],
  createKeys: [] as string[],
  loseNextResponse: false,
  preIdempotencyRefusal: null as null | {
    statusCode: number;
    type: string;
    code?: string;
    payment_intent?: { object: "payment_intent" };
  },
  inFlightKeys: new Set<string>(),
  updates: [] as Array<Record<string, unknown>>,
  alerts: [] as Array<{ severity: string; event: string }>,
  rows: {} as Record<string, Record<string, unknown>>,
}));

const synthetic = (raw: Record<string, unknown>) =>
  Stripe.errors.generateV1Error({ message: "synthetic", ...raw } as never);

const fakeStripe = {
  paymentIntents: {
    create: async (
      params: { amount: number; currency: string; customer: string; metadata?: Record<string, string> },
      opts: { idempotencyKey: string },
    ) => {
      const key = opts.idempotencyKey;
      h.createKeys.push(key);
      // Refused at authentication or authorization: no saved result is looked up or written.
      if (h.preIdempotencyRefusal) throw synthetic(h.preIdempotencyRefusal);
      // The same key is still executing: 409, nothing saved.
      if (h.inFlightKeys.has(key)) {
        throw synthetic({ statusCode: 409, type: "invalid_request_error", code: "idempotency_key_in_use" });
      }
      // A saved result for this key is replayed verbatim.
      const saved = h.ledger.get(key);
      if (saved) return saved;
      // A new key executes: the card is charged and the result is saved.
      const n = h.intentsCreated.length + 1;
      const pi = {
        id: `pi_synthetic_${n}`,
        object: "payment_intent",
        status: "succeeded",
        amount: params.amount,
        currency: params.currency,
        customer: params.customer,
        livemode: false,
        latest_charge: `ch_synthetic_${n}`,
        metadata: params.metadata ?? {},
      };
      h.intentsCreated.push(pi.id);
      h.ledger.set(key, pi);
      if (h.loseNextResponse) {
        h.loseNextResponse = false;
        throw new Stripe.errors.StripeConnectionError({ message: "synthetic: response lost after Stripe executed" });
      }
      return pi;
    },
    retrieve: async () => {
      throw new Error("retrieve must not be reached: the attempt never recorded an intent id");
    },
    cancel: async () => {
      throw new Error("cancel must not be reached");
    },
  },
};

vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => false,
  getStripe: () => fakeStripe,
}));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: () => fakeStripe,
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (input: { severity: string; event: string }) => {
    h.alerts.push({ severity: input.severity, event: input.event });
  },
}));
vi.mock("@/lib/billing/charge-description", () => ({
  buildChargeDescription: () => "desc",
}));
vi.mock("@/lib/consent/current-card-authorization", () => {
  const signed = async () => ({
    kind: "signed_current",
    signatureId: "sig-1",
    templateId: "tpl-1",
    templateVersion: 3,
    signedAt: "2026-08-01T00:00:00.000Z",
  });
  return {
    getChargeReadyCardAuthorizationStatus: signed,
    getCardAuthorizationStatus: signed,
  };
});

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const PRACTITIONER = "44444444-4444-4444-8444-444444444444";
const SESSION = "55555555-5555-4555-8555-555555555555";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";
const AMOUNT = 12000;
const KEY = `hone:session_payment:${ATTEMPT}:v1`;

// The statuses that hold a session's slot: payment_charge_attempts_active_session_payment_uniq
// (0394) and session-payment-eligibility's blockingStatuses.
const SLOT_HOLDING = new Set(["ready", "pending_stripe", "succeeded"]);

// Reads return a snapshot. Updates on payment_charge_attempts apply only when
// every eq/is filter matches the stored row, as the conditional UPDATE would.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      const filters: Array<[string, unknown]> = [];
      let payload: Record<string, unknown> | null = null;
      const read = () => ({ data: h.rows[table] ? { ...h.rows[table] } : null, error: null });
      const write = () => {
        h.updates.push({ ...(payload ?? {}) });
        const row = h.rows[table];
        if (!row || !filters.every(([col, v]) => !(col in row) || row[col] === v)) {
          return { data: [], error: null };
        }
        Object.assign(row, payload, { updated_at: new Date().toISOString() });
        return { data: [{ id: row.id }], error: null };
      };
      q.select = () => (payload ? Promise.resolve(write()) : q);
      q.eq = (col: string, v: unknown) => {
        filters.push([col, v]);
        return q;
      };
      q.is = (col: string, v: unknown) => {
        filters.push([col, v]);
        return q;
      };
      for (const m of ["in", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => read();
      q.single = async () => read();
      q.then = (resolve: (v: unknown) => unknown) => resolve(payload ? write() : read());
      q.update = (p: Record<string, unknown>) => {
        payload = p;
        return q;
      };
      q.insert = () => {
        throw new Error(`unexpected insert on ${table}`);
      };
      return q;
    },
    // The claim follows the stored row, as claim_session_payment_charge_attempt (0187) does:
    // ready -> pending_stripe ("claimed"); pending_stripe -> "already_pending".
    rpc: async (name: string) => {
      if (name !== "claim_session_payment_charge_attempt") return { data: null, error: null };
      const row = h.rows.payment_charge_attempts;
      const before = row.status as string;
      let result: string;
      if (before === "ready") {
        Object.assign(row, { status: "pending_stripe", stripe_idempotency_key: KEY, updated_at: new Date().toISOString() });
        result = "claimed";
      } else if (before === "pending_stripe") {
        result = "already_pending";
      } else if (before === "succeeded") {
        result = "already_succeeded";
      } else {
        result = "not_ready";
      }
      return {
        data: [{ ...row, result, attempt_id: row.id, status_before_claim: before }],
        error: null,
      };
    },
  }),
}));

const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");

beforeEach(() => {
  h.ledger = new Map();
  h.intentsCreated = [];
  h.createKeys = [];
  h.loseNextResponse = false;
  h.preIdempotencyRefusal = null;
  h.inFlightKeys = new Set();
  h.updates = [];
  h.alerts = [];
  h.rows = {
    payment_charge_attempts: {
      id: ATTEMPT,
      studio_id: STUDIO,
      charge_reason: "session_payment",
      client_id: CLIENT,
      session_id: SESSION,
      appointment_id: APPOINTMENT,
      amount_cents: AMOUNT,
      currency: "cad",
      status: "ready",
      stripe_livemode: false,
      client_payment_method_id: "cpm-1",
      card_authorization_signature_id: "sig-1",
      stripe_account_id: "acct_test",
      stripe_customer_id: "cus_test",
      stripe_payment_method_id: "pm_test",
      stripe_payment_intent_id: null,
      stripe_idempotency_key: null,
      stripe_status: null,
      updated_at: new Date().toISOString(),
      created_at: "2026-08-01T00:00:00.000Z",
    },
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
    studio_payment_settings: { stripe_account_status: "enabled", stripe_charges_enabled: true, stripe_account_id: "acct_test", stripe_livemode: false },
    studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
    client_stripe_customers: { stripe_customer_id: "cus_test" },
  };
});

const run = () =>
  runSessionPaymentCharge({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: PRACTITIONER } as never);
const attempt = () => h.rows.payment_charge_attempts;

// Step 1: Stripe charges the card under KEY but the response never arrives.
async function firstSendChargesButResponseIsLost() {
  h.loseNextResponse = true;
  const first = await run();
  expect(first).toMatchObject({ ok: false, outcome: "needs_manual_review" });
  expect(h.intentsCreated, "Stripe created and confirmed one intent").toEqual(["pi_synthetic_1"]);
  expect(attempt()).toMatchObject({ status: "pending_stripe", stripe_payment_intent_id: null });
}

describe("a replay refused before Stripe's idempotency layer must not free the session's slot", () => {
  const PRE_IDEMPOTENCY: Array<[string, { statusCode: number; type: string; code?: string }]> = [
    ["401 authentication_error (the API key is not valid)", { statusCode: 401, type: "authentication_error" }],
    ["403 permission_error (no access to the connected account)", { statusCode: 403, type: "permission_error" }],
  ];
  it("keeps a charge pending if a refused retry carries an intent without an ID or status", async () => {
    await firstSendChargesButResponseIsLost();
    h.alerts = [];
    h.preIdempotencyRefusal = {
      statusCode: 400,
      type: "invalid_request_error",
      payment_intent: { object: "payment_intent" },
    };

    expect(await run()).toMatchObject({ ok: false, outcome: "needs_manual_review", attemptId: ATTEMPT });
    expect(attempt()).toMatchObject({ status: "pending_stripe", stripe_payment_intent_id: null });
    expect(h.alerts).toContainEqual({ severity: "critical", event: "session_payment_needs_manual_review" });

    h.preIdempotencyRefusal = null;
    expect(await run()).toMatchObject({ ok: true, outcome: "succeeded", stripePaymentIntentId: "pi_synthetic_1" });
    expect(h.createKeys).toEqual([KEY, KEY, KEY]);
    expect(h.intentsCreated).toEqual(["pi_synthetic_1"]);
  });

  for (const [name, refusal] of PRE_IDEMPOTENCY) {
    it(`${name}: the attempt keeps holding the slot while the first intent may have succeeded`, async () => {
      await firstSendChargesButResponseIsLost();

      h.preIdempotencyRefusal = refusal;
      h.alerts = [];
      const replay = await run();

      expect(h.createKeys, "the replay re-sent the same key").toEqual([KEY, KEY]);
      expect(h.ledger.get(KEY), "Stripe still holds the succeeded first intent").toMatchObject({ status: "succeeded" });
      // Soft, so one run reports every broken part of the property.
      expect.soft(SLOT_HOLDING.has(attempt().status as string), `slot freed: attempt status is ${String(attempt().status)}`).toBe(true);
      expect.soft(h.updates.some((u) => u.status === "failed"), "a terminal failed write was made").toBe(false);
      expect.soft(replay.outcome, "a refusal of the replay proves nothing about the first send").not.toBe("failed");
      expect(h.alerts).toContainEqual({ severity: "critical", event: "session_payment_needs_manual_review" });
    });
  }
});

describe("CONTROLS (green on main): the fake follows Stripe's idempotency", () => {
  it("a replay that reaches the idempotency layer gets the original intent and records it; no second intent", async () => {
    await firstSendChargesButResponseIsLost();

    const replay = await run();

    expect(replay).toMatchObject({ ok: true, outcome: "succeeded", stripePaymentIntentId: "pi_synthetic_1" });
    expect(h.intentsCreated).toEqual(["pi_synthetic_1"]);
    expect(attempt()).toMatchObject({ status: "succeeded", stripe_payment_intent_id: "pi_synthetic_1" });
  });

  it("recovers the original charge after its card was replaced while the response was missing", async () => {
    await firstSendChargesButResponseIsLost();
    Object.assign(h.rows.client_payment_methods, { status: "removed", removed_at: new Date().toISOString() });

    const replay = await run();

    expect(replay).toMatchObject({ ok: true, outcome: "succeeded", stripePaymentIntentId: "pi_synthetic_1" });
    expect(h.createKeys).toEqual([KEY, KEY]);
    expect(h.intentsCreated).toEqual(["pi_synthetic_1"]);
    expect(attempt().status).toBe("succeeded");
  });

  it("a 409 for a key still executing maps to StripeAPIError, which is not definitive: the row stays pending_stripe", async () => {
    expect(synthetic({ statusCode: 409, type: "invalid_request_error", code: "idempotency_key_in_use" }))
      .toBeInstanceOf(Stripe.errors.StripeAPIError);
    Object.assign(attempt(), { status: "pending_stripe", stripe_idempotency_key: KEY, updated_at: new Date().toISOString() });
    h.inFlightKeys.add(KEY);

    const replay = await run();

    expect(replay).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.updates.some((u) => u.status === "failed")).toBe(false);
    expect(attempt().status).toBe("pending_stripe");
  });
});
