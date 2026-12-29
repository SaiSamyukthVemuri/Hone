import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Stripe from "stripe";
import { STRIPE_NO_INTENT_CREATED } from "@/lib/billing/manual-fee-attempt-state";

// HON-11 #1, CHARGE. A Stripe error that does not prove "no money moved" must
// never be recorded as a terminal `failed`.
//
// THE DEFECT. runSessionPaymentCharge sent EVERY `Stripe.errors.StripeError`
// down the terminal branch. `StripeConnectionError` and `StripeAPIError` are
// subclasses, so a PaymentIntent create that Stripe accepted but whose response
// never arrived became `failed`. The card then re-offers Prepare, a new attempt
// is a new idempotency key (`hone:session_payment:<attemptId>:v1`), and running
// it can charge the client a second time. The same file already said why that
// is wrong (`session-payment-charge.ts`, the unknown-error branch): "a transient
// network error after Stripe accepted the request could have already moved
// money".
//
// WHY THIS DRIVES THE REAL RUNNER. A grep for the classifier cannot tell whether
// the runner REACHES it. So Stripe and the admin client are faked (same shape as
// payment-zero-row-concurrent-success) and the real runSessionPaymentCharge
// decides. The negative control swaps the classifier back to the retired rule
// ("every StripeError is terminal") and proves these same tests then fail.

const h = vi.hoisted(() => ({
  createError: null as unknown,
  clientThrows: false,
  claimCalls: 0,
  createReply: null as Record<string, unknown> | null,
  retrieveReply: null as Record<string, unknown> | null,
  retrieveError: null as unknown,
  retrieveCalls: 0,
  claimPaymentIntentId: null as string | null,
  createKeys: [] as string[],
  alerts: [] as Array<{ severity: string; event: string }>,
  alertInputs: [] as unknown[],
  updates: [] as Array<Record<string, unknown>>,
  rows: {} as Record<string, unknown>,
  claimResult: "claimed" as string,
  claimUpdatedAt: null as string | null,
  sdk: null as Stripe | null,
  /** Negative control: restore the pre-HON-11 rule. */
  legacyRule: false,
}));

const fakeStripe = {
  on: (event: "request", handler: (e: Stripe.RequestEvent) => void) => h.sdk?.on(event, handler),
  off: (event: "request", handler: (e: Stripe.RequestEvent) => void) => h.sdk?.off(event, handler),
  paymentIntents: {
    create: async (params: unknown, opts: { idempotencyKey: string }) => {
      h.createKeys.push(opts.idempotencyKey);
      if (h.sdk) return h.sdk.paymentIntents.create(params as Stripe.PaymentIntentCreateParams, opts);
      if (h.createReply) return h.createReply;
      throw h.createError;
    },
    retrieve: async () => {
      h.retrieveCalls += 1;
      if (h.retrieveReply) return h.retrieveReply;
      throw h.retrieveError ?? new Error("retrieve must not be reached");
    },
    cancel: async () => {
      throw new Error("cancel must not be reached");
    },
  },
};

vi.mock("@/lib/billing/stripe-error-outcome", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/billing/stripe-error-outcome")>();
  const { default: S } = await import("stripe");
  return {
    isDefinitiveStripeRefusal: (err: unknown) =>
      h.legacyRule ? err instanceof S.errors.StripeError : real.isDefinitiveStripeRefusal(err),
    isDefinitiveChargeRefusal: (err: unknown) =>
      h.legacyRule ? err instanceof S.errors.StripeError : real.isDefinitiveChargeRefusal(err),
  };
});
vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => false,
  getStripe: () => fakeStripe,
}));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: () => {
    if (h.clientThrows) throw new Error("studio payment jurisdiction read failed");
    return fakeStripe;
  },
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (input: { severity: string; event: string }) => {
    h.alerts.push({ severity: input.severity, event: input.event });
    h.alertInputs.push(input);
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

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      let isUpdate = false;
      let payload: Record<string, unknown> | null = null;
      const read = () => ({ data: h.rows[table] ?? null, error: null });
      q.select = () => {
        if (isUpdate) {
          h.updates.push(payload ?? {});
          return Promise.resolve({ data: [{ id: ATTEMPT }], error: null });
        }
        return q;
      };
      for (const m of ["eq", "is", "in", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => read();
      q.single = async () => read();
      q.then = (resolve: (v: unknown) => unknown) => {
        if (isUpdate) h.updates.push(payload ?? {});
        return resolve(isUpdate ? { data: [{ id: ATTEMPT }], error: null } : read());
      };
      q.update = (p: Record<string, unknown>) => {
        isUpdate = true;
        payload = p;
        return q;
      };
      q.insert = () => {
        throw new Error(`unexpected insert on ${table}`);
      };
      return q;
    },
    rpc: async (name: string) => {
      if (name !== "claim_session_payment_charge_attempt") return { data: null, error: null };
      h.claimCalls += 1;
      return {
        data: [
          {
            result: h.claimResult,
            attempt_id: ATTEMPT,
            studio_id: STUDIO,
            client_id: CLIENT,
            session_id: SESSION,
            appointment_id: APPOINTMENT,
            charge_reason: "session_payment",
            amount_cents: AMOUNT,
            currency: "cad",
            client_payment_method_id: "cpm-1",
            card_authorization_signature_id: "sig-1",
            stripe_account_id: "acct_test",
            stripe_customer_id: "cus_test",
            stripe_payment_method_id: "pm_test",
            stripe_payment_intent_id: h.claimPaymentIntentId,
            stripe_idempotency_key: null,
            status_before_claim: h.claimResult === "claimed" ? "ready" : "pending_stripe",
            // Recent, so an `already_pending` retry is inside the
            // reconciliation window and reaches paymentIntents.create.
            updated_at: h.claimUpdatedAt ?? new Date().toISOString(),
          },
        ],
        error: null,
      };
    },
  }),
}));

const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");

const ATTEMPT_ROW = {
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
  updated_at: "2026-08-01T00:00:00.000Z",
};

beforeEach(() => {
  h.createError = null;
  h.clientThrows = false;
  h.claimCalls = 0;
  h.createReply = null;
  h.retrieveReply = null;
  h.retrieveError = null;
  h.retrieveCalls = 0;
  h.claimPaymentIntentId = null;
  h.createKeys = [];
  h.alerts = [];
  h.alertInputs = [];
  h.updates = [];
  h.claimResult = "claimed";
  h.claimUpdatedAt = null;
  h.sdk = null;
  h.legacyRule = false;
  h.rows = {
    payment_charge_attempts: ATTEMPT_ROW,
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
    // Explicit verified synthetic configuration; no runtime country default.
    studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
    client_stripe_customers: { stripe_customer_id: "cus_test" },
  };
});

const run = () =>
  runSessionPaymentCharge({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: PRACTITIONER } as never);

const wroteFailed = () => h.updates.some((u) => u.status === "failed");
const raisedManualReview = () =>
  h.alerts.some((a) => a.severity === "critical" && a.event === "session_payment_needs_manual_review");

const raw = (over: Record<string, unknown> = {}) => ({ message: "synthetic", ...over });

// The outcome is UNKNOWN: Stripe may have processed the request.
const AMBIGUOUS: Array<[string, () => unknown]> = [
  ["StripeConnectionError (response lost after Stripe accepted)", () => new Stripe.errors.StripeConnectionError(raw())],
  ["StripeAPIError (5xx)", () => new Stripe.errors.StripeAPIError(raw({ statusCode: 500, type: "api_error" }))],
  ["an unrecognised StripeError subtype (TemporarySessionExpiredError)", () => new Stripe.errors.TemporarySessionExpiredError(raw())],
  ["a bare StripeError", () => new Stripe.errors.StripeError(raw())],
  ["StripeRateLimitError (429: transient, retrying may succeed, an intent may exist)", () => new Stripe.errors.StripeRateLimitError(raw({ statusCode: 429 }))],
  ["StripeIdempotencyError (key reused; the earlier request may have succeeded)", () => new Stripe.errors.StripeIdempotencyError(raw({ type: "idempotency_error", statusCode: 400 }))],
];

// Stripe answered, and the answer was no. Terminal, exactly as before.
const DEFINITIVE: Array<[string, () => unknown]> = [
  ["StripeCardError (declined)", () => new Stripe.errors.StripeCardError(raw({ code: "card_declined", type: "card_error", statusCode: 402 }))],
  ["StripeInvalidRequestError", () => new Stripe.errors.StripeInvalidRequestError(raw({ type: "invalid_request_error", statusCode: 400 }))],
  ["StripeAuthenticationError", () => new Stripe.errors.StripeAuthenticationError(raw({ statusCode: 401 }))],
  ["StripePermissionError", () => new Stripe.errors.StripePermissionError(raw({ statusCode: 403 }))],
];

describe("HON-11 #1 charge: an UNKNOWN outcome stays pending for manual review", () => {
  for (const [name, make] of AMBIGUOUS) {
    it(`${name}: needs_manual_review, row NOT written failed, critical alert`, async () => {
      h.createError = make();
      const r = await run();
      expect(r).toMatchObject({ ok: false, outcome: "needs_manual_review" });
      expect(wroteFailed(), "the row must stay pending_stripe, never terminal failed").toBe(false);
      expect(raisedManualReview()).toBe(true);
    });
  }
});

describe("HON-11 #1 charge: a DEFINITIVE refusal is still terminal (unchanged)", () => {
  for (const [name, make] of DEFINITIVE) {
    it(`${name}: failed, row written failed`, async () => {
      h.createError = make();
      const r = await run();
      expect(r).toMatchObject({ ok: false, outcome: "failed" });
      expect(wroteFailed()).toBe(true);
      expect(raisedManualReview()).toBe(false);
    });
  }

  describe("E2: the stored 'no PaymentIntent was created' fact", () => {
    const failedWrite = () => h.updates.find((u) => u.status === "failed") as Record<string, unknown> | undefined;
    for (const [name, make] of DEFINITIVE.filter(([n]) => !n.includes("CardError"))) {
      it(`${name} with no intent: records no_intent_created (this is what frees the appointment)`, async () => {
        h.createError = make();
        await run();
        expect(failedWrite()).toMatchObject({ stripe_payment_intent_id: null, stripe_status: "no_intent_created" });
      });
    }
    it("a CardError with NO intent on it is ambiguous: failed, but NO no_intent_created fact (it keeps blocking)", async () => {
      h.createError = new Stripe.errors.StripeCardError(raw({ code: "card_declined", type: "card_error", statusCode: 402 }));
      await run();
      expect(failedWrite()).toMatchObject({ stripe_payment_intent_id: null, stripe_status: null });
    });
    for (const [name, make] of AMBIGUOUS) {
      it(`${name}: never records the fact (the row is not even written failed)`, async () => {
        h.createError = make();
        await run();
        expect(h.updates.some((u) => u.stripe_status === "no_intent_created")).toBe(false);
      });
    }
  });

  it("authentication_required still shows its own message", async () => {
    h.createError = new Stripe.errors.StripeCardError(
      raw({ code: "authentication_required", type: "card_error", statusCode: 402 }),
    );
    const r = await run();
    expect(r).toMatchObject({ outcome: "failed", failureCode: "authentication_required" });
  });
});

describe("HON-11 #1 charge: an unknown outcome can never become a second charge", () => {
  it("a retry of the pending attempt reuses the SAME idempotency key, so Stripe cannot create a second charge", async () => {
    h.createError = new Stripe.errors.StripeConnectionError(raw());
    await run();
    // The practitioner presses Run again: the claim finds the row pending.
    h.claimResult = "already_pending";
    await run();
    expect(h.createKeys).toHaveLength(2);
    expect(new Set(h.createKeys).size).toBe(1);
    expect(h.createKeys[0]).toBe(`hone:session_payment:${ATTEMPT}:v1`);
  });

  // Prepare is what would mint a new attempt (and so a new key). A
  // pending_stripe attempt blocks it twice over.
  const root = join(__dirname, "../../..");
  const read = (p: string) => readFileSync(join(root, p), "utf8");

  it("the card offers Prepare again only after failed / cancelled / blocked, never pending_stripe", () => {
    const card = read("components/session-payment-prepare-card.tsx");
    const m = card.match(/const TERMINAL_RETRY_STATUSES = new Set\(\[([\s\S]*?)\]\)/);
    expect(m).not.toBeNull();
    expect(m![1]).not.toMatch(/pending_stripe/);
    expect(m![1]).toMatch(/"failed"/);
  });

  it("eligibility refuses a new attempt while one is pending_stripe", () => {
    const elig = read("lib/billing/session-payment-eligibility.ts");
    expect(elig).toMatch(/const blockingStatuses = new Set\(\[\s*"ready",\s*"pending_stripe",\s*"succeeded",?\s*\]\)/);
  });

  it("the database refuses a second active attempt while one is pending_stripe (0105 partial unique index)", () => {
    const sql = read("supabase/migrations/0105_mode_scoped_active_attempt_uniqueness.sql");
    expect(sql).toMatch(
      /create unique index payment_charge_attempts_active_session_payment_uniq[\s\S]*?status in \('ready', 'pending_stripe', 'succeeded'\)/,
    );
  });
});

describe("NEGATIVE CONTROL: the retired rule fails these tests", () => {
  for (const [name, make] of AMBIGUOUS.slice(0, 2)) {
    it(`with every StripeError terminal again, ${name} is written FAILED (the double-charge setup)`, async () => {
      h.legacyRule = true;
      h.createError = make();
      const r = await run();
      expect(r).toMatchObject({ outcome: "failed" });
      expect(wroteFailed()).toBe(true);
    });
  }
});

describe("source shape: the runner consults the classifier in its terminal branch", () => {
  const src = readFileSync(join(__dirname, "../../../lib/billing/session-payment-charge.ts"), "utf8");
  it("the terminal branch is gated on isDefinitiveChargeRefusal (a 429 is not a refusal) and on the send not being a resend", () => {
    expect(src).toMatch(
      /if \(\s*err instanceof Stripe\.errors\.StripeError &&\s*isDefinitiveChargeRefusal\(err\) &&\s*!refusedRetry\s*\) \{/,
    );
    expect(src.match(/instanceof Stripe\.errors\.StripeError/g)).toHaveLength(1);
  });
});


// Runtime privacy regression: provider prose is untrusted even when its outcome
// classification is definitive. Keep the financial state and SDK count pinned.
describe("provider message privacy on the legacy charge producer", () => {
  for (const code of ["card_declined", "authentication_required"]) {
    it(`${code}: excludes provider prose from result, ledger, alerts and diagnostics`, async () => {
      const privateText = "synthetic-private@example.invalid token=synthetic-secret";
      const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        h.createError = new Stripe.errors.StripeCardError(raw({
          message: privateText, code, type: "card_error", statusCode: 402,
        }));
        const result = await run();
        expect(result).toMatchObject({ ok: false, outcome: "failed", failureCode: code });
        expect(wroteFailed()).toBe(true);
        expect(h.createKeys).toHaveLength(1);
        expect(h.alerts).toContainEqual({
          severity: code === "authentication_required" ? "critical" : "warning",
          event: "session_payment_charge_failed",
        });
        expect(JSON.stringify([result, h.updates, h.alertInputs, diagnostic.mock.calls]))
          .not.toContain(privateText);
      } finally {
        diagnostic.mockRestore();
      }
    });
  }

  it("unknown outcome keeps pending and one SDK call without logging provider prose", async () => {
    const privateText = "synthetic-private@example.invalid token=synthetic-secret";
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      h.createError = new Error(privateText);
      const result = await run();
      expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
      expect(wroteFailed()).toBe(false);
      expect(raisedManualReview()).toBe(true);
      expect(h.createKeys).toHaveLength(1);
      expect(JSON.stringify([result, h.updates, h.alertInputs, diagnostic.mock.calls]))
        .not.toContain(privateText);
    } finally {
      diagnostic.mockRestore();
    }
  });
});


it("known-original retrieve failure excludes provider prose and never creates another intent", async () => {
  const privateText = "synthetic-private@example.invalid token=synthetic-secret";
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    h.claimResult = "already_pending";
    h.claimPaymentIntentId = "pi_synthetic_original";
    h.rows.payment_charge_attempts = {
      ...ATTEMPT_ROW, status: "pending_stripe",
      stripe_payment_intent_id: h.claimPaymentIntentId,
    };
    h.retrieveError = new Error(privateText);
    const result = await run();
    expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.retrieveCalls).toBe(1);
    expect(h.createKeys).toHaveLength(0);
    expect(wroteFailed()).toBe(false);
    expect(raisedManualReview()).toBe(true);
    expect(JSON.stringify([result, h.updates, h.alertInputs, diagnostic.mock.calls]))
      .not.toContain(privateText);
  } finally {
    diagnostic.mockRestore();
  }
});


for (const path of ["create reply", "known-original reconciliation"]) {
  it(`${path}: canceled intent excludes last_payment_error prose without changing failed state`, async () => {
    const privateText = "synthetic-private@example.invalid token=synthetic-secret";
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const reply = {
        id: "pi_synthetic_canceled", status: "canceled", amount: AMOUNT, currency: "cad",
        customer: "cus_test", livemode: false,
        last_payment_error: { code: "card_declined", message: privateText },
      };
      if (path === "create reply") {
        h.createReply = reply;
      } else {
        h.claimResult = "already_pending";
        h.claimPaymentIntentId = reply.id;
        h.rows.payment_charge_attempts = {
          ...ATTEMPT_ROW, status: "pending_stripe", stripe_payment_intent_id: reply.id,
        };
        h.retrieveReply = reply;
      }
      const result = await run();
      expect(result).toMatchObject({ ok: false, outcome: "failed", failureCode: "card_declined" });
      expect(h.updates).toContainEqual(expect.objectContaining({
        status: "failed", stripe_payment_intent_id: reply.id, stripe_status: "canceled",
      }));
      expect(h.createKeys).toHaveLength(path === "create reply" ? 1 : 0);
      expect(h.retrieveCalls).toBe(path === "create reply" ? 0 : 1);
      expect(h.alerts).toContainEqual({ severity: "warning", event: "session_payment_charge_failed" });
      expect(JSON.stringify([result, h.updates, h.alertInputs, diagnostic.mock.calls]))
        .not.toContain(privateText);
    } finally {
      diagnostic.mockRestore();
    }
  });
}

// A THROWN DECLINE BINDS THE INTENT. Real Stripe answers a declined off-session charge with a card error that carries the
// PaymentIntent (requires_payment_method). The row must store that id, or the payment_intent.payment_failed event that
// finishes the attempt can never match it. Nothing else changes: no failed write, no cancel, the critical alert stays.
describe("a thrown decline that carries a live PaymentIntent binds the intent id and writes nothing terminal", () => {
  const declineWith = (pi: Record<string, unknown>) =>
    new Stripe.errors.StripeCardError(
      raw({ code: "card_declined", type: "card_error", statusCode: 402, payment_intent: pi }) as never,
    );
  const PI = { id: "pi_thrown_decline", status: "requires_payment_method", amount: AMOUNT, currency: "cad" };
  const bindWrites = () => h.updates.filter((u) => "stripe_payment_intent_id" in u && u.status === undefined);

  it("binds the id and the status on the pending claim, keeps the critical alert, writes no failure, and cancels nothing", async () => {
    h.createError = declineWith(PI);
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "needs_manual_review", stripePaymentIntentId: PI.id });
    expect(bindWrites()).toEqual([{ stripe_payment_intent_id: PI.id, stripe_status: "requires_payment_method" }]);
    expect(wroteFailed(), "never a terminal failure from a non-canceled intent").toBe(false);
    expect(raisedManualReview()).toBe(true);
  });
  it("an error that names an intent id but NO status binds the id and does not write a status (nothing is blanked)", async () => {
    h.createError = declineWith({ id: "pi_thrown_no_status", amount: AMOUNT, currency: "cad" });
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "needs_manual_review", stripePaymentIntentId: "pi_thrown_no_status" });
    expect(bindWrites()).toEqual([{ stripe_payment_intent_id: "pi_thrown_no_status" }]);
    expect(bindWrites()[0]).not.toHaveProperty("stripe_status");
    expect(wroteFailed()).toBe(false);
    expect(raisedManualReview()).toBe(true);
  });
  it("a requires_action intent on a thrown error binds too, and is not written failed", async () => {
    h.createError = declineWith({ ...PI, id: "pi_thrown_action", status: "requires_action" });
    await run();
    expect(bindWrites()).toEqual([{ stripe_payment_intent_id: "pi_thrown_action", stripe_status: "requires_action" }]);
    expect(wroteFailed()).toBe(false);
  });
  it("a replay under the SAME idempotency key binds the same id again, never a second charge", async () => {
    h.createError = declineWith(PI);
    await run();
    h.claimResult = "already_pending";
    await run();
    expect(new Set(h.createKeys).size).toBe(1);
    expect(h.createKeys[0]).toBe(`hone:session_payment:${ATTEMPT}:v1`);
    expect(new Set(bindWrites().map((u) => u.stripe_payment_intent_id))).toEqual(new Set([PI.id]));
    expect(wroteFailed()).toBe(false);
  });
  it("an attempt that already holds ANOTHER intent id refuses to overwrite it, and still raises the manual-review alert", async () => {
    h.rows.payment_charge_attempts = { ...ATTEMPT_ROW, stripe_payment_intent_id: "pi_other" };
    h.createError = declineWith(PI);
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.updates.some((u) => u.stripe_payment_intent_id === PI.id)).toBe(false);
    expect(h.alerts.some((a) => a.event === "session_payment_nonterminal_write_refused")).toBe(true);
    expect(raisedManualReview()).toBe(true);
    expect(wroteFailed()).toBe(false);
  });
  it("a canceled intent on the error still takes the terminal failed path (unchanged)", async () => {
    h.createError = declineWith({ ...PI, id: "pi_thrown_canceled", status: "canceled" });
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "failed" });
    expect(wroteFailed()).toBe(true);
    expect(bindWrites()).toEqual([]);
  });
  it("a decline with NO intent still records failed and binds nothing (unchanged)", async () => {
    h.createError = new Stripe.errors.StripeInvalidRequestError(raw({ type: "invalid_request_error", statusCode: 400 }));
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "failed" });
    expect(wroteFailed()).toBe(true);
    expect(bindWrites()).toEqual([]);
  });
  it("a RETURNED declined intent is unchanged: retained by the same write and reported as manual review", async () => {
    h.createReply = { ...PI, customer: "cus_test", livemode: false };
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "needs_manual_review", stripePaymentIntentId: PI.id });
    expect(h.updates).toContainEqual({ stripe_payment_intent_id: PI.id, stripe_status: "requires_payment_method" });
    expect(wroteFailed()).toBe(false);
  });
});

// HON-90. Hone decides whether a studio may be charged, whatever the provider would allow. A sandbox US account that was NOT onboarded
// accepted a real charge when the executor was run on an attempt prepared earlier; live Stripe refuses it itself, Hone must too.
describe("HON-90: the charge executor refuses a studio whose account is not ready, before any Stripe request", () => {
  const NOT_READY: Array<[string, Record<string, unknown>]> = [
    ["restricted", { stripe_account_status: "restricted", stripe_charges_enabled: false }],
    ["pending", { stripe_account_status: "pending", stripe_charges_enabled: false }],
    ["status enabled but charges_enabled false", { stripe_account_status: "enabled", stripe_charges_enabled: false }],
    ["charges_enabled true but status not enabled", { stripe_account_status: "restricted", stripe_charges_enabled: true }],
    ["no snapshot fields at all", {}],
  ];
  for (const [name, patch] of NOT_READY) {
    it(`${name}: no PaymentIntent create, and the attempt is not charged`, async () => {
      h.rows.studio_payment_settings = { stripe_account_id: "acct_test", stripe_livemode: false, ...patch };
      h.createReply = { id: "pi_x", status: "succeeded" } as never; // Stripe WOULD accept it
      const r = await run();
      expect(h.createKeys, "Stripe was never asked to charge").toEqual([]);
      expect(r).toMatchObject({ ok: false });
    });
  }
  it("CONTROL (not vacuous): the same studio with an enabled account with charges enabled does reach Stripe", async () => {
    h.createReply = { id: "pi_x", status: "succeeded", amount: 22500, currency: "cad", latest_charge: "ch_x" } as never;
    await run();
    expect(h.createKeys.length).toBe(1);
  });
});

// HON-90 (Insurance F2). The readiness guard is for the point where a NEW charge would start. A CLAIMED attempt (pending_stripe) may
// already have a charge at Stripe, so a replay must still reconcile with it even if the account has since left 'enabled'.
describe("HON-90: the readiness guard applies to unclaimed attempts only", () => {
  const NOT_ENABLED = { stripe_account_id: "acct_test", stripe_livemode: false, stripe_account_status: "restricted", stripe_charges_enabled: false };

  it("a claimed pending_stripe attempt with a not-enabled snapshot still reaches reconciliation (the PaymentIntent is retrieved)", async () => {
    h.rows.studio_payment_settings = NOT_ENABLED;
    h.claimResult = "already_pending";
    h.claimPaymentIntentId = "pi_synthetic_original";
    h.rows.payment_charge_attempts = { ...ATTEMPT_ROW, status: "pending_stripe", stripe_payment_intent_id: h.claimPaymentIntentId };
    h.retrieveError = new Error("provider unreachable");
    const r = await run();
    expect(h.retrieveCalls, "reconciliation was reached").toBe(1);
    expect(r).not.toMatchObject({ outcome: "lineage_mismatch" });
    expect(h.createKeys).toEqual([]); // and no new charge is started
  });

  it("a 'ready' attempt with the same not-enabled snapshot is refused before any Stripe request", async () => {
    h.rows.studio_payment_settings = NOT_ENABLED;
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "lineage_mismatch" });
    expect(h.retrieveCalls).toBe(0);
    expect(h.createKeys).toEqual([]);
  });
});

describe("HON-90 (Codex P1) charge: the Stripe client is resolved BEFORE the claim", () => {
  it("a failed client/jurisdiction read refuses the charge with the attempt still 'ready' (nothing claimed, nothing sent), and a retry then proceeds", async () => {
    h.clientThrows = true;
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "blocked" });
    expect(h.claimCalls, "no claim was made").toBe(0);
    expect(h.createKeys).toEqual([]);
    h.clientThrows = false;
    h.createError = new Stripe.errors.StripeCardError(raw({ code: "card_declined", type: "card_error", statusCode: 402 }));
    await run();
    expect(h.createKeys, "the retry reached Stripe").toHaveLength(1);
  });
});

// B3 (launch readiness): the double-charge investigation. Two presses, a retry
// after a timeout, or a split-payment run racing the legacy run can each send a
// second create for the SAME attempt. The only way that becomes a second charge
// is a NEW attempt (so a new idempotency key), and a new attempt needs this one
// to be written failed. These pin the two paths that could do that.
describe("B3: a same-key replay that collides with the first request never frees the attempt", () => {
  const inFlight = { error: { type: "idempotency_error", message: "There is currently another in-progress request using this Idempotent Key. Please try again later." } };
  const paramsChanged = { error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters they were first used with." } };
  const declined = { error: { type: "card_error", code: "card_declined", message: "Your card was declined." } };
  async function sdkError(status: number, body: unknown): Promise<unknown> {
    const fetchFn = async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_test" } });
    const client = new Stripe("sk_test_synthetic", { httpClient: Stripe.createFetchHttpClient(fetchFn as typeof fetch), maxNetworkRetries: 0 });
    try {
      await client.paymentIntents.create({ amount: AMOUNT, currency: "cad" }, { idempotencyKey: `hone:session_payment:${ATTEMPT}:v1` });
    } catch (err) {
      return err;
    }
    throw new Error("the synthetic Stripe response did not reject");
  }

  it("the installed SDK turns Stripe's 409 (first request still in flight) into an error the runner does not treat as a refusal", async () => {
    const { isDefinitiveChargeRefusal } = await vi.importActual<typeof import("@/lib/billing/stripe-error-outcome")>("@/lib/billing/stripe-error-outcome");
    const err = await sdkError(409, inFlight);
    expect(err).toBeInstanceOf(Stripe.errors.StripeError);
    expect(isDefinitiveChargeRefusal(err)).toBe(false);
    const mismatch = await sdkError(400, paramsChanged);
    expect(mismatch).toBeInstanceOf(Stripe.errors.StripeIdempotencyError);
    expect(isDefinitiveChargeRefusal(mismatch)).toBe(false);
    expect(isDefinitiveChargeRefusal(await sdkError(402, declined)), "control: a decline is a refusal").toBe(true);
  });

  it("the replay that gets that 409 keeps the attempt pending for manual review and writes nothing failed", async () => {
    h.claimResult = "already_pending";
    h.createError = await sdkError(409, inFlight);
    const result = await run();
    expect(h.createKeys).toEqual([`hone:session_payment:${ATTEMPT}:v1`]);
    expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(wroteFailed()).toBe(false);
    expect(raisedManualReview()).toBe(true);
  });
});

describe("B3: a pending attempt with no PaymentIntent id is re-sent only while Stripe still holds its key", () => {
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

  it("claimed 59 minutes ago: the retry sends once more under the SAME key", async () => {
    h.claimResult = "already_pending";
    h.claimUpdatedAt = minutesAgo(59);
    h.createError = new Stripe.errors.StripeConnectionError(raw());
    await run();
    expect(h.createKeys).toEqual([`hone:session_payment:${ATTEMPT}:v1`]);
  });

  it("claimed 61 minutes ago: nothing is sent, nothing is written failed, and it goes to manual review", async () => {
    h.claimResult = "already_pending";
    h.claimUpdatedAt = minutesAgo(61);
    const result = await run();
    expect(h.createKeys).toEqual([]);
    expect(result).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(wroteFailed()).toBe(false);
    expect(raisedManualReview()).toBe(true);
  });

  it("the window (60 minutes) is far inside the 24 hours Stripe keeps an idempotency key", () => {
    const src = readFileSync(join(__dirname, "../../../lib/billing/session-payment-charge.ts"), "utf8");
    const minutes = Number(/const RECONCILIATION_WINDOW_MINUTES = (\d+);/.exec(src)?.[1]);
    expect(minutes).toBe(60);
    expect(minutes).toBeLessThan(24 * 60);
  });
});

// B3, REPRODUCED. stripe-node resends a create on a lost connection, under the
// same idempotency key, inside ONE runner call (maxNetworkRetries defaults to 2;
// the fee path already turns this off). If that resend is refused before Stripe's
// idempotency layer (401 key not valid, 403 no access to the connected account),
// the runner sees a definitive refusal on a "claimed" attempt and records failed
// plus no_intent_created, although the lost first request may have charged the
// card. failed frees the session, a new attempt gets a new key, and a second run
// charges the client again. Driven through the real SDK with a fake fetch.
describe("B3: an SDK resend that is refused never frees an attempt whose first send was lost", () => {
  function sdkWithLostFirstSend(refusal: { status: number; body: unknown }, lost: () => Error = () => new TypeError("fetch failed: the connection closed after Stripe accepted the request"), options: ConstructorParameters<typeof Stripe>[1] = {}) {
    let sends = 0;
    const fetchFn = async () => {
      sends += 1;
      if (sends === 1) throw lost();
      return new Response(JSON.stringify(refusal.body), { status: refusal.status, headers: { "content-type": "application/json", "request-id": "req_test" } });
    };
    const client = new Stripe("sk_test_synthetic", { ...options, httpClient: Stripe.createFetchHttpClient(fetchFn as unknown as typeof fetch) });
    return { client };
  }
  const REFUSALS: Array<[string, { status: number; body: unknown }]> = [
    ["401 authentication_error", { status: 401, body: { error: { type: "invalid_request_error", message: "Invalid API Key provided" } } }],
    ["403 permission_error", { status: 403, body: { error: { type: "invalid_request_error", message: "The provided key does not have access to account" } } }],
  ];
  for (const [name, refusal] of REFUSALS) {
    it(`${name} on the resend: the attempt stays pending for manual review, with no failed and no 'no intent' fact`, async () => {
      h.sdk = sdkWithLostFirstSend(refusal).client;
      const result = await run();
      expect({
        outcome: result.outcome,
        wroteFailed: wroteFailed(),
        recordedNoIntent: h.updates.some((u) => u.stripe_status === STRIPE_NO_INTENT_CREATED),
      }).toEqual({ outcome: "needs_manual_review", wroteFailed: false, recordedNoIntent: false });
    });
  }
  it("an ECONNRESET first send is resent once even with maxNetworkRetries: 0 (the fee setting), and that refused resend frees nothing either", async () => {
    const reset = () => Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    h.sdk = sdkWithLostFirstSend(REFUSALS[0][1], reset, { maxNetworkRetries: 0 }).client;
    const result = await run();
    expect({ outcome: result.outcome, wroteFailed: wroteFailed() }).toEqual({ outcome: "needs_manual_review", wroteFailed: false });
  });
  it("control: a refusal of the ONLY send still records failed and the 'no intent' fact (HON-11 unchanged)", async () => {
    const fetchFn = async () => new Response(JSON.stringify(REFUSALS[0][1].body), { status: 401, headers: { "content-type": "application/json" } });
    h.sdk = new Stripe("sk_test_synthetic", { httpClient: Stripe.createFetchHttpClient(fetchFn as unknown as typeof fetch) });
    const result = await run();
    expect({
      outcome: result.outcome,
      wroteFailed: wroteFailed(),
      recordedNoIntent: h.updates.some((u) => u.stripe_status === STRIPE_NO_INTENT_CREATED),
    }).toEqual({ outcome: "failed", wroteFailed: true, recordedNoIntent: true });
  });
});

describe("B3 review: each guard of the refused-resend rule is needed", () => {
  const JSON_HEADERS = { "content-type": "application/json", "request-id": "req_test" };
  const lostThen = (status: number, body: unknown) => {
    let sends = 0;
    const fetchFn = async () => {
      sends += 1;
      if (sends === 1) throw new TypeError("fetch failed: the connection closed after Stripe accepted the request");
      return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
    };
    return new Stripe("sk_test_synthetic", { httpClient: Stripe.createFetchHttpClient(fetchFn as unknown as typeof fetch) });
  };
  const AUTH_401 = { error: { type: "invalid_request_error", message: "Invalid API Key provided" } };

  it("key filter: another request on the same shared client during this send does not turn a plain refusal into manual review", async () => {
    let client: Stripe | null = null;
    const fetchFn = async (_url: unknown, init?: { headers?: HeadersInit }) => {
      const key = new Headers(init?.headers).get("idempotency-key");
      if (key === `hone:session_payment:${ATTEMPT}:v1`) {
        await client!.customers.create({}, { idempotencyKey: "an-unrelated-request" }).catch(() => undefined);
      }
      return new Response(JSON.stringify(AUTH_401), { status: 401, headers: JSON_HEADERS });
    };
    client = new Stripe("sk_test_synthetic", { httpClient: Stripe.createFetchHttpClient(fetchFn as unknown as typeof fetch), maxNetworkRetries: 0 });
    let otherSends = 0;
    client.on("request", (e: Stripe.RequestEvent) => { if (e.idempotency_key === "an-unrelated-request") otherSends += 1; });
    h.sdk = client;
    const result = await run();
    expect(otherSends, "the unrelated request really went out during this send").toBe(1);
    expect({ outcome: result.outcome, wroteFailed: wroteFailed() }).toEqual({ outcome: "failed", wroteFailed: true });
  });

  it("PaymentIntent exemption: a refused resend that carries a live intent still stores the intent id on the row", async () => {
    const body = { error: { type: "invalid_request_error", message: "synthetic", payment_intent: { id: "pi_on_resend", status: "requires_payment_method" } } };
    h.sdk = lostThen(400, body);
    const result = await run();
    expect(result).toMatchObject({ outcome: "needs_manual_review", stripePaymentIntentId: "pi_on_resend" });
    expect(h.updates.some((u) => u.stripe_payment_intent_id === "pi_on_resend")).toBe(true);
    expect(wroteFailed()).toBe(false);
  });

  it("card-decline exemption: a card decline on the resend is Stripe's stored answer and still writes failed", async () => {
    h.sdk = lostThen(402, { error: { type: "card_error", code: "card_declined", message: "Your card was declined." } });
    const result = await run();
    expect({ outcome: result.outcome, wroteFailed: wroteFailed() }).toEqual({ outcome: "failed", wroteFailed: true });
  });

  it("listener removal: the runner leaves no request listener on the shared client after each call", async () => {
    const client = lostThen(401, AUTH_401);
    const emitter = (client as unknown as { _emitter: { listenerCount: (e: string) => number } })._emitter;
    h.sdk = client;
    for (let i = 0; i < 3; i += 1) {
      h.claimResult = i === 0 ? "claimed" : "already_pending";
      await run();
      expect(emitter.listenerCount("request")).toBe(0);
    }
  });

  it("retry window: a later call's ONLY send refused (401/403) keeps the attempt pending, because an earlier call's send may have charged", async () => {
    for (const status of [401, 403]) {
      h.updates = [];
      h.alerts = [];
      h.claimResult = "already_pending";
      h.claimUpdatedAt = new Date(Date.now() - 10 * 60_000).toISOString();
      h.rows.payment_charge_attempts = { ...ATTEMPT_ROW, status: "pending_stripe" };
      const fetchFn = async () => new Response(JSON.stringify(AUTH_401), { status, headers: JSON_HEADERS });
      h.sdk = new Stripe("sk_test_synthetic", { httpClient: Stripe.createFetchHttpClient(fetchFn as unknown as typeof fetch) });
      const result = await run();
      expect({ status, outcome: result.outcome, wroteFailed: wroteFailed(), manualReview: raisedManualReview() })
        .toEqual({ status, outcome: "needs_manual_review", wroteFailed: false, manualReview: true });
    }
  });
});

it("[seed 5101] reconciles a charge after Stripe accepted it and the response timed out", async () => {
  const seed = 5101;
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 9, 12) + seed });
  try {
    const charges = new Map<string, string>();
    const intent = { id: `pi_${seed}`, latest_charge: `ch_${seed}`, amount: AMOUNT, currency: "cad", status: "succeeded" };
    const provider = async (_url: unknown, init?: RequestInit) => {
      const key = new Headers(init?.headers).get("idempotency-key");
      if (!key) throw new Error("Missing idempotency key");
      const payload = String(init?.body);
      if (!charges.has(key)) {
        charges.set(key, payload);
        throw new DOMException("Timed out after capture", "TimeoutError");
      }
      if (charges.get(key) !== payload) {
        return Response.json({ error: { type: "idempotency_error", message: "Payload changed" } }, { status: 400 });
      }
      return Response.json(intent);
    };
    h.sdk = new Stripe("sk_test_synthetic", { httpClient: Stripe.createFetchHttpClient(provider), maxNetworkRetries: 0 });
    h.claimUpdatedAt = new Date().toISOString();
    expect(await run()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(charges.size).toBe(1);
    expect(h.updates).toEqual([]);
    h.claimResult = "already_pending";
    h.rows.payment_charge_attempts = { ...ATTEMPT_ROW, status: "pending_stripe", stripe_idempotency_key: h.createKeys[0] };
    vi.setSystemTime(Date.now() + 3_600_000);
    expect(await run()).toMatchObject({ ok: true, committedNow: true, stripePaymentIntentId: intent.id });
    expect(h.updates).toEqual([expect.objectContaining({
      status: "succeeded", stripe_payment_intent_id: intent.id, stripe_charge_id: intent.latest_charge,
    })]);
    h.rows.payment_charge_attempts = { ...ATTEMPT_ROW, ...h.updates[0] };
    expect(await run()).toMatchObject({ ok: true, committedNow: false, stripePaymentIntentId: intent.id });
    expect(h.createKeys).toEqual(Array(2).fill(`hone:session_payment:${ATTEMPT}:v1`));
    expect(charges.size).toBe(1);
    expect(h.updates).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});
