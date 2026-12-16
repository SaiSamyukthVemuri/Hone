import { beforeEach, describe, expect, it, vi } from "vitest";

// Sam, 16 Dec 2026 (#2301): preserve the payment method of any in-flight
// transaction. A charge prepared before a card replacement still charges the
// card it stored; a charge prepared after it uses the new card; nothing ever
// charges a payment method the attempt did not store.
const h = vi.hoisted(() => ({
  createParams: [] as Array<Record<string, unknown>>,
  pmRetrieves: [] as string[],
  pm: { customer: "cus_test" } as { customer: string | null } | Error,
  rows: {} as Record<string, unknown>,
  updates: [] as Array<{ table: string; patch: Record<string, unknown> }>,
}));
const fakeStripe = {
  paymentIntents: {
    create: async (params: Record<string, unknown>) => {
      h.createParams.push(params);
      return { id: "pi_test", status: "succeeded", amount: params.amount, currency: params.currency, latest_charge: "ch_test", customer: params.customer, livemode: false, metadata: params.metadata };
    },
    retrieve: async () => { throw new Error("retrieve must not be reached"); },
    cancel: async () => { throw new Error("cancel must not be reached"); },
  },
  paymentMethods: {
    retrieve: async (id: string) => {
      h.pmRetrieves.push(id);
      if (h.pm instanceof Error) throw h.pm;
      return { id, customer: h.pm.customer };
    },
  },
};
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false, getStripe: () => fakeStripe }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: () => fakeStripe }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {}, recordOpsAlertDurably: async () => true }));
vi.mock("@/lib/billing/charge-description", () => ({ buildChargeDescription: () => "desc" }));
vi.mock("@/lib/consent/current-card-authorization", () => {
  const signed = async () => ({ kind: "signed_current", signatureId: "sig-1", templateId: "tpl-1", templateVersion: 3, signedAt: "2026-08-01T00:00:00.000Z" });
  return { getChargeReadyCardAuthorizationStatus: signed, getCardAuthorizationStatus: signed };
});
const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const PRACTITIONER = "44444444-4444-4444-8444-444444444444";
const SESSION = "55555555-5555-4555-8555-555555555555";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";
const HOUR = 60 * 60 * 1000;
const REPLACED_AT = new Date(Date.now() - 2 * HOUR).toISOString();
const BEFORE = new Date(Date.now() - 3 * HOUR).toISOString();
const AFTER = new Date(Date.now() - HOUR).toISOString();
const OLD_CARD = { id: "cpm-old", stripe_payment_method_id: "pm_old" };
const NEW_CARD = { id: "cpm-new", stripe_payment_method_id: "pm_new" };
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      let isUpdate = false;
      const read = () => ({ data: h.rows[table] ?? null, error: null });
      q.select = () => (isUpdate ? Promise.resolve({ data: [{ id: ATTEMPT }], error: null }) : q);
      for (const m of ["eq", "is", "in", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => read();
      q.single = async () => read();
      q.then = (resolve: (v: unknown) => unknown) => resolve(isUpdate ? { data: [{ id: ATTEMPT }], error: null } : read());
      q.update = (patch: Record<string, unknown>) => { isUpdate = true; h.updates.push({ table, patch }); return q; };
      q.lte = () => q;
      q.insert = () => { throw new Error(`unexpected insert on ${table}`); };
      return q;
    },
    rpc: async (name: string) => {
      if (name !== "claim_session_payment_charge_attempt") return { data: null, error: null };
      const row = h.rows.payment_charge_attempts as Record<string, unknown>;
      return {
        data: [{
          result: "claimed", attempt_id: ATTEMPT, studio_id: STUDIO, client_id: CLIENT, session_id: SESSION,
          appointment_id: APPOINTMENT, charge_reason: "session_payment", amount_cents: 12000, currency: "usd",
          client_payment_method_id: row.client_payment_method_id, card_authorization_signature_id: "sig-1", stripe_account_id: "acct_test",
          stripe_customer_id: "cus_test", stripe_payment_method_id: row.stripe_payment_method_id, stripe_payment_intent_id: null,
          stripe_idempotency_key: null, status_before_claim: "ready", updated_at: new Date().toISOString(),
        }],
        error: null,
      };
    },
  }),
}));
const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");

function setup(args: {
  stored: { id: string; stripe_payment_method_id: string };
  attemptCreatedAt: string;
  card: { id: string; stripe_payment_method_id: string; status: "active" | "removed"; removed_at: string | null };
}) {
  h.rows = {
    payment_charge_attempts: {
      id: ATTEMPT, studio_id: STUDIO, charge_reason: "session_payment", client_id: CLIENT, session_id: SESSION,
      appointment_id: APPOINTMENT, amount_cents: 12000, currency: "usd", status: "ready",
      stripe_livemode: false, client_payment_method_id: args.stored.id, card_authorization_signature_id: "sig-1",
      stripe_account_id: "acct_test", stripe_customer_id: "cus_test", stripe_payment_method_id: args.stored.stripe_payment_method_id,
      stripe_payment_intent_id: null, stripe_idempotency_key: null, updated_at: args.attemptCreatedAt, created_at: args.attemptCreatedAt,
    },
    client_payment_methods: {
      studio_id: STUDIO, client_id: CLIENT, stripe_livemode: false, stripe_account_id: "acct_test",
      stripe_customer_id: "cus_test", card_authorization_signature_id: "sig-1", ...args.card,
    },
    studio_payment_settings: {
      stripe_account_status: "enabled", stripe_charges_enabled: true, stripe_account_id: "acct_test", stripe_livemode: false,
      stripe_account_country: "US", stripe_account_country_conflict: null,
    },
    studio_payment_jurisdictions: { payment_country: "US", payment_currency: "usd" },
    client_stripe_customers: { stripe_customer_id: "cus_test" },
  };
}
const run = () => runSessionPaymentCharge({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: PRACTITIONER } as never);
const charged = () => h.createParams.map((p) => p.payment_method);

beforeEach(() => {
  h.createParams = [];
  h.pmRetrieves = [];
  h.pm = { customer: "cus_test" };
  h.updates = [];
});

describe("a card replacement does not disrupt or redirect a charge in flight", () => {
  it("a charge prepared before the replacement charges the old card it stored", async () => {
    setup({ stored: OLD_CARD, attemptCreatedAt: BEFORE, card: { ...OLD_CARD, status: "removed", removed_at: REPLACED_AT } });
    const r = await run();
    expect(r).toMatchObject({ ok: true });
    expect(charged()).toEqual(["pm_old"]);
    expect(h.pmRetrieves).toEqual(["pm_old"]);
  });

  it("a charge prepared after the replacement stores and charges the new card", async () => {
    setup({ stored: NEW_CARD, attemptCreatedAt: AFTER, card: { ...NEW_CARD, status: "active", removed_at: null } });
    const r = await run();
    expect(r).toMatchObject({ ok: true });
    expect(charged()).toEqual(["pm_new"]);
  });

  it("an attempt that stored the old card after it was retired is refused", async () => {
    setup({ stored: OLD_CARD, attemptCreatedAt: AFTER, card: { ...OLD_CARD, status: "removed", removed_at: REPLACED_AT } });
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "lineage_mismatch", message: "Card or studio details no longer match this session payment. Refresh and try again." });
    expect(charged()).toEqual([]);
  });

  it("a retired card whose Stripe payment method was detached is refused", async () => {
    h.pm = { customer: null };
    setup({ stored: OLD_CARD, attemptCreatedAt: BEFORE, card: { ...OLD_CARD, status: "removed", removed_at: REPLACED_AT } });
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "lineage_mismatch", message: "Card or studio details no longer match this session payment. Refresh and try again." });
    expect(charged()).toEqual([]);
  });

  it("a retired card whose payment method cannot be read at Stripe is refused", async () => {
    h.pm = new Error("No such PaymentMethod");
    setup({ stored: OLD_CARD, attemptCreatedAt: BEFORE, card: { ...OLD_CARD, status: "removed", removed_at: REPLACED_AT } });
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "lineage_mismatch" });
    expect(charged()).toEqual([]);
  });

  it("never charges a payment method the attempt did not store", async () => {
    setup({ stored: OLD_CARD, attemptCreatedAt: BEFORE, card: { id: OLD_CARD.id, stripe_payment_method_id: "pm_new", status: "removed", removed_at: REPLACED_AT } });
    const retired = await run();
    setup({ stored: OLD_CARD, attemptCreatedAt: BEFORE, card: { id: OLD_CARD.id, stripe_payment_method_id: "pm_new", status: "active", removed_at: null } });
    const active = await run();
    expect(retired).toMatchObject({ ok: false, outcome: "lineage_mismatch" });
    expect(active).toMatchObject({ ok: false, outcome: "lineage_mismatch" });
    expect(charged()).toEqual([]);
  });
});

describe("an abandoned prepared charge expires after 24 hours (Sam, #2301)", () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const DAY = 24 * 60 * 60 * 1000;

  it("a ready charge prepared 24 hours ago is never charged, and its expiry is recorded", async () => {
    setup({ stored: NEW_CARD, attemptCreatedAt: ago(DAY + 1000), card: { ...NEW_CARD, status: "active", removed_at: null } });
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "blocked", message: expect.stringContaining("expired") });
    expect(charged()).toEqual([]);
    expect(h.updates).toEqual([{ table: "payment_charge_attempts", patch: expect.objectContaining({ status: "cancelled", cancelled_by_practitioner_id: null }) }]);
  });

  it("a ready charge prepared just under 24 hours ago still charges", async () => {
    setup({ stored: NEW_CARD, attemptCreatedAt: ago(DAY - 60_000), card: { ...NEW_CARD, status: "active", removed_at: null } });
    const r = await run();
    expect(r).toMatchObject({ ok: true });
    expect(charged()).toEqual(["pm_new"]);
    expect(h.updates.some((u) => u.patch.status === "cancelled")).toBe(false);
  });
});
