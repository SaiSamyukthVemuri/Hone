import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/billing/prepared-charge-expiry", async (actual) => ({ ...(await actual<object>()), isPreparedChargeExpired: () => false, expireStalePreparedCharges: async () => ({ ok: true, expired: 0 }) }));

// HON-255: a claim refused by 0477 (another chart of the visit holds card money) or any claim result the runner does not know
// must never reach Stripe. The runner only proceeds on "claimed" or an "already_pending" being reconciled.

const h = vi.hoisted(() => ({
  claimResult: "claimed",
  guard: "clear" as "clear" | "card_money_elsewhere" | "unavailable",
  guardCalls: 0,
  createKeys: [] as string[],
  updates: [] as Array<Record<string, unknown>>,
  alerts: [] as Array<{ severity: string; event: string }>,
  rows: {} as Record<string, Record<string, unknown>>,
}));

const fakeStripe = {
  paymentIntents: {
    create: async (params: { amount: number; currency: string; customer: string }, opts: { idempotencyKey: string }) => {
      h.createKeys.push(opts.idempotencyKey);
      return { id: "pi_synthetic_1", object: "payment_intent", status: "succeeded", amount: params.amount, currency: params.currency,
        customer: params.customer, livemode: false, latest_charge: "ch_synthetic_1", metadata: {} };
    },
    retrieve: async () => {
      throw new Error("retrieve must not be reached");
    },
    cancel: async () => {
      throw new Error("cancel must not be reached");
    },
  },
};

vi.mock("@/lib/billing/appointment-card-guard", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/appointment-card-guard")>()),
  checkAppointmentCardMoney: async () => {
    h.guardCalls += 1;
    // The pre-claim read is clear (the race passes it); the read after a refused claim sees the other chart's money.
    return h.guardCalls === 1 ? "clear" : h.guard;
  },
}));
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
    rpc: async (name: string) => {
      if (name !== "claim_session_payment_charge_attempt") return { data: null, error: null };
      const row = h.rows.payment_charge_attempts;
      const before = row.status;
      if (h.claimResult === "claimed") Object.assign(row, { status: "pending_stripe", stripe_idempotency_key: KEY, updated_at: new Date().toISOString() });
      return { data: [{ ...row, result: h.claimResult, attempt_id: row.id, status_before_claim: before }], error: null };
    },
  }),
}));

const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");
const { CARD_MONEY_ELSEWHERE_ERROR } = await import("@/lib/billing/appointment-card-guard");

beforeEach(() => {
  h.claimResult = "claimed";
  h.guard = "clear";
  h.guardCalls = 0;
  h.createKeys = [];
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

describe("HON-255 the runner reaches Stripe only for a claim it won", () => {
  it("a claim refused because another chart of the visit holds card money: nothing is sent, and staff are told why", async () => {
    h.claimResult = "not_ready";
    h.guard = "card_money_elsewhere";
    expect(await run()).toMatchObject({ ok: false, outcome: "blocked", message: CARD_MONEY_ELSEWHERE_ERROR });
    expect(h.createKeys).toEqual([]);
  });

  it("an ordinary not_ready refusal keeps its message and sends nothing", async () => {
    h.claimResult = "not_ready";
    expect(await run()).toMatchObject({ ok: false, outcome: "blocked", message: "This session payment is not in a chargeable state." });
    expect(h.createKeys).toEqual([]);
  });

  it("a claim result the runner does not know never reaches Stripe", async () => {
    h.claimResult = "card_money_elsewhere";
    expect(await run()).toMatchObject({ ok: false, outcome: "blocked" });
    expect(h.createKeys).toEqual([]);
  });

  it("CONTROL: a claim this call won is sent once", async () => {
    expect(await run()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.createKeys).toEqual([`hone:session_payment:${ATTEMPT}:v1`]);
  });
});
