import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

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
const AMOUNT = 8800;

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
  subtotal_cents: 8000,
  tax_cents: 800,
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
    studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
    client_stripe_customers: { stripe_customer_id: "cus_test" },
  };
});

const run = () =>
  runSessionPaymentCharge({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: PRACTITIONER } as never);


describe("a taxed single card payment, charged through fake Stripe", () => {
  it("asks Stripe for the stored taxed total: $80.00 at 10% is a PaymentIntent for 8800", async () => {
    const params: Array<Record<string, unknown>> = [];
    fakeStripe.paymentIntents.create = (async (p: unknown, opts: { idempotencyKey: string }) => {
      params.push(p as Record<string, unknown>);
      h.createKeys.push(opts.idempotencyKey);
      return { id: "pi_taxed", status: "succeeded", amount: AMOUNT, currency: "cad", latest_charge: "ch_taxed" };
    }) as typeof fakeStripe.paymentIntents.create;
    await run();
    expect(params).toHaveLength(1);
    expect(params[0]).toMatchObject({ amount: 8800, currency: "cad" });
    expect(h.createKeys).toEqual([`hone:session_payment:${ATTEMPT}:v1`]);
    expect(h.updates.some((u) => u.status === "failed")).toBe(false);
  });
});
