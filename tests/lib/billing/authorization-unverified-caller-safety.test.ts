import { beforeEach, describe, expect, it, vi } from "vitest";

class Tripwire extends Error {}

const h = vi.hoisted(() => ({
  cardAuthKind: "authorization_unverified" as string,
  stmts: [] as Array<{ table: string; op: string }>,
  rpcs: [] as string[],
  stripeCalls: [] as string[],
  rows: {} as Record<string, unknown>,
}));

vi.mock("@/lib/consent/current-card-authorization", () => ({
  getChargeReadyCardAuthorizationStatus: async () => ({
    kind: h.cardAuthKind,
    signatureId: "sig-1",
    templateId: "tpl-1",
    templateVersion: 3,
    signedAt: "2026-08-01T00:00:00.000Z",
  }),
  getCardAuthorizationStatus: async () => ({
    kind: h.cardAuthKind,
    signatureId: "sig-1",
    templateId: "tpl-1",
    templateVersion: 3,
    signedAt: "2026-08-01T00:00:00.000Z",
  }),
}));

function stripeTripwire(): never {
  throw new Tripwire("Stripe was contacted on an unverifiable authorization");
}
const fakeStripe = {
  paymentIntents: {
    create: (...a: unknown[]) => {
      h.stripeCalls.push("paymentIntents.create");
      void a;
      return stripeTripwire();
    },
    retrieve: () => {
      h.stripeCalls.push("paymentIntents.retrieve");
      return stripeTripwire();
    },
    cancel: () => {
      h.stripeCalls.push("paymentIntents.cancel");
      return stripeTripwire();
    },
  },
  setupIntents: {
    create: () => {
      h.stripeCalls.push("setupIntents.create");
      return stripeTripwire();
    },
  },
  refunds: {
    create: () => {
      h.stripeCalls.push("refunds.create");
      return stripeTripwire();
    },
  },
};

vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => false,
  getStripe: () => fakeStripe,
}));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: async () => ({
    ok: true,
    stripe: fakeStripe,
    stripeAccountId: "acct_test",
  }),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {} }));
vi.mock("@/lib/billing/charge-description", () => ({
  buildChargeDescription: () => "desc",
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      const read = () => {
        h.stmts.push({ table, op: "select" });
        return { data: h.rows[table] ?? null, error: null };
      };
      const write = (op: string) => {
        h.stmts.push({ table, op });
        throw new Tripwire(
          `WRITE ${op} on ${table} during an unverifiable authorization`,
        );
      };
      q.select = () => q;
      q.eq = () => q;
      q.is = () => q;
      q.in = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.maybeSingle = async () => read();
      q.single = async () => read();
      q.then = (resolve: (v: unknown) => unknown) => resolve(read());
      q.insert = () => write("insert");
      q.update = () => write("update");
      q.upsert = () => write("upsert");
      q.delete = () => write("delete");
      return q;
    },
    rpc: (name: string) => {
      h.rpcs.push(name);
      throw new Tripwire(`RPC ${name} during an unverifiable authorization`);
    },
  }),
}));

const { runSessionPaymentCharge } = await import(
  "@/lib/billing/session-payment-charge"
);
const { getSessionPaymentEligibility } = await import(
  "@/lib/billing/session-payment-eligibility"
);

const STUDIO = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const PRACTITIONER = "44444444-4444-4444-8444-444444444444";

const HEALTHY_ATTEMPT = {
  id: ATTEMPT,
  studio_id: STUDIO,
  charge_reason: "session_payment",
  client_id: "22222222-2222-4222-8222-222222222222",
  session_id: "55555555-5555-4555-8555-555555555555",
  appointment_id: null,
  amount_cents: 12000,
  currency: "cad",
  status: "pending",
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
  h.cardAuthKind = "authorization_unverified";
  h.stmts = [];
  h.rpcs = [];
  h.stripeCalls = [];
  h.rows = {
    payment_charge_attempts: HEALTHY_ATTEMPT,
    client_payment_methods: {
      id: HEALTHY_ATTEMPT.client_payment_method_id,
      studio_id: HEALTHY_ATTEMPT.studio_id,
      client_id: HEALTHY_ATTEMPT.client_id,
      status: "active",
      stripe_livemode: false,
      stripe_account_id: HEALTHY_ATTEMPT.stripe_account_id,
      stripe_customer_id: HEALTHY_ATTEMPT.stripe_customer_id,
      stripe_payment_method_id: HEALTHY_ATTEMPT.stripe_payment_method_id,
      card_authorization_signature_id:
        HEALTHY_ATTEMPT.card_authorization_signature_id,
    },
    studio_payment_settings: {
      stripe_account_status: "enabled",
      stripe_charges_enabled: true,
      stripe_account_id: HEALTHY_ATTEMPT.stripe_account_id,
      stripe_livemode: false,
    },
    studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
    client_stripe_customers: {
      stripe_customer_id: HEALTHY_ATTEMPT.stripe_customer_id,
    },
  };
});

describe("EXECUTE: an unverifiable authorization cannot reach money", () => {
  it("refuses, and never writes, never calls an RPC, never touches Stripe", async () => {
    const res = await runSessionPaymentCharge({
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
    });

    expect(res.ok).toBe(false);

    expect(h.stripeCalls).toEqual([]);
    expect(h.rpcs).toEqual([]);
    expect(h.stmts.filter((s) => s.op !== "select")).toEqual([]);
  });

  it("the refusal does not accuse the client or the studio", async () => {
    const res = await runSessionPaymentCharge({
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
    });
    const message = res.ok ? "" : res.message;

    expect(message).not.toMatch(/re-?sign/i);
    expect(message).not.toMatch(/no longer current/i);
    expect(message).not.toMatch(/unsigned|has not signed/i);
    expect(message).not.toMatch(/57014|statement timeout|PGRST|supabase/i);
    expect(message).toMatch(/could not be verified/i);
    expect(message).toMatch(/try again/i);
  });

  it("CONTROL: the tripwires really do fire when authorization IS current", async () => {
    h.cardAuthKind = "signed_current";
    await expect(
      runSessionPaymentCharge({
        attemptId: ATTEMPT,
        studioId: STUDIO,
        practitionerId: PRACTITIONER,
      }),
    ).rejects.toBeInstanceOf(Tripwire);
    expect(h.rpcs).toContain("claim_session_payment_charge_attempt");
  });
});

describe("PREPARE: an unverifiable authorization is never eligible", () => {
  const SESSION = HEALTHY_ATTEMPT.session_id;
  const CLIENT = HEALTHY_ATTEMPT.client_id;

  function prepareRows() {
    return {
      sessions: {
        id: SESSION,
        studio_id: STUDIO,
        client_id: CLIENT,
        modality: "electrolysis",
        started_at: "2026-08-01T00:00:00.000Z",
        ended_at: "2026-08-01T01:00:00.000Z",
        price_paid_cents: null,
        appointment_id: "66666666-6666-4666-8666-666666666666",
        appointments: {
          id: "66666666-6666-4666-8666-666666666666",
          status: "completed",
          starts_at: "2026-08-01T00:00:00.000Z",
        },
      },
      client_payment_methods: {
        id: HEALTHY_ATTEMPT.client_payment_method_id,
        brand: "visa",
        last4: "4242",
        exp_month: 12,
        exp_year: 2030,
        status: "active",
        stripe_livemode: false,
        stripe_account_id: HEALTHY_ATTEMPT.stripe_account_id,
        stripe_customer_id: HEALTHY_ATTEMPT.stripe_customer_id,
        stripe_payment_method_id: HEALTHY_ATTEMPT.stripe_payment_method_id,
        card_authorization_signature_id:
          HEALTHY_ATTEMPT.card_authorization_signature_id,
      },
      studio_payment_settings: {
        stripe_account_status: "enabled",
        stripe_charges_enabled: true,
        stripe_account_id: HEALTHY_ATTEMPT.stripe_account_id,
        stripe_livemode: false,
      },
      studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
      payment_charge_attempts: [],
    };
  }

  beforeEach(() => {
    h.rows = prepareRows();
  });

  it("is NOT eligible, so the caller returns before the attempt INSERT", async () => {
    const e = await getSessionPaymentEligibility({
      studioId: STUDIO,
      sessionId: SESSION,
    });
    expect(e.eligible).toBe(false);
    expect(h.stmts.filter((s) => s.op !== "select")).toEqual([]);
    expect(h.rpcs).toEqual([]);
    expect(h.stripeCalls).toEqual([]);
  });

  it("blocks EXPLICITLY, with retryable copy - not via the generic fallback", async () => {
    const e = await getSessionPaymentEligibility({
      studioId: STUDIO,
      sessionId: SESSION,
    });
    const reasons = e.eligible ? [] : e.blockingReasons;
    const joined = reasons.join(" | ");

    expect(reasons.length).toBeGreaterThan(0);
    expect(joined).toMatch(/could not be verified/i);
    expect(joined).toMatch(/try again/i);
    expect(joined).not.toMatch(/re-?sign/i);
    expect(joined).not.toMatch(/must add a card/i);
    expect(joined).not.toMatch(/57014|statement timeout|PGRST/i);
  });

  it("CONTROL: the same fixtures ARE eligible when authorization is current", async () => {
    h.cardAuthKind = "signed_current";
    const e = await getSessionPaymentEligibility({
      studioId: STUDIO,
      sessionId: SESSION,
    });
    expect(e.eligible).toBe(true);
  });
});
