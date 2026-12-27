import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-90: a Canadian studio without an enabled platform fee works exactly as it did before the fee existed. EXPECTED was recorded on the commit before the
// fee code (259987677f): this file passes there and here. It imports nothing that is new. READS counts every database read, in order.
type Rec = Record<string, unknown>;
const h = vi.hoisted(() => ({ live: true, world: "no row", rows: {} as Record<string, Record<string, unknown> | null>, stripe: [] as unknown[], alerts: [] as string[], writes: [] as string[], reads: [] as string[], event: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
const client = vi.hoisted(() => ({
  on: () => undefined, off: () => undefined,
  webhooks: { constructEvent: () => h.event },
  paymentMethods: { retrieve: async () => null },
  paymentIntents: {
    create: async (params: Record<string, unknown>, options: unknown) => { h.stripe.push(["paymentIntents.create", params, options]); return { id: "pi_1", status: "succeeded", amount: params.amount, currency: params.currency, latest_charge: "ch_1" }; },
  },
  refunds: {
    create: async (params: Record<string, unknown>, options: unknown) => {
      h.stripe.push(["refunds.create", params, options]);
      return { id: "re_1", status: "succeeded", amount: params.amount, currency: "cad", charge: "ch_1", payment_intent: "pi_1", created: 1_700_000_000, metadata: params.metadata };
    },
  },
}));
vi.mock("@/lib/stripe/server", async (actual) => ({ ...(await actual<typeof import("@/lib/stripe/server")>()), inferStripeLivemode: () => h.live, getStripe: () => client }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: () => client }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => undefined }));
vi.mock("@/lib/ops/alerts", () => {
  const keep = async (a: { event: string }) => { h.alerts.push(a.event); return true; };
  return { recordOpsAlert: keep, recordOpsAlertDurably: keep };
});
vi.mock("@/lib/billing/charge-description", () => ({ buildChargeDescription: () => "desc" }));
vi.mock("@/lib/consent/current-card-authorization", () => {
  const signed = async () => ({ kind: "signed_current", signatureId: "sig-1", templateId: "tpl-1", templateVersion: 3, signedAt: "2026-08-01T00:00:00.000Z" });
  return { getChargeReadyCardAuthorizationStatus: signed, getCardAuthorizationStatus: signed };
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Rec = {}; let patch: Rec | null = null; let columns = ""; const filters: Array<[string, unknown]> = [];
      const answer = (): { data: unknown; error: unknown } | Promise<never> => {
        if (patch) {
          h.writes.push(`${table}: ${Object.keys(patch).sort().join(",")}`);
          const row = h.rows[table];
          if (!row || !filters.every(([c, v]) => (row[c] ?? null) === v)) return { data: [], error: null };
          Object.assign(row, patch);
          return { data: [{ id: row.id }], error: null };
        }
        const feeRead = table.includes("platform_fee") || columns.includes("platform_fee");
        if (feeRead && h.world === "0597 not applied") return { data: null, error: { code: columns.includes("platform_fee_cents") ? "42703" : "PGRST205" } };
        const separate = feeRead && !columns.includes("charge_reason");
        if (separate && h.world === "fee reads fail") return { data: null, error: { code: "57014" } };
        if (table.includes("platform_fee") && h.world === "fee reads throw") throw new Error("network");
        if (table.includes("platform_fee") && h.world === "fee reads never answer") return new Promise(() => undefined);
        return { data: h.rows[table] ?? null, error: null };
      };
      q.select = (c: string) => { columns = c ?? ""; if (!patch) h.reads.push(table); return q; };
      q.eq = (c: string, v: unknown) => { filters.push([c, v]); return q; };
      q.is = (c: string, v: unknown) => { filters.push([c, v]); return q; };
      for (const m of ["in", "or", "neq", "lt", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => { const a = await answer(); return patch ? { data: (a.data as unknown[])[0] ?? null, error: a.error } : a; };
      q.single = q.maybeSingle;
      q.update = (p: Rec) => { patch = p; return q; };
      q.insert = async (p: Rec) => { h.writes.push(`${table}: insert ${Object.keys(p).sort().join(",")}`); return { error: null }; };
      q.then = (done: (v: unknown) => unknown, fail: (e: unknown) => unknown) => (async () => { const a = await answer(); return patch || a.error ? a : { data: a.data ? [a.data] : [], error: null }; })().then(done, fail);
      return q;
    },
    rpc: async (name: string) => {
      const claimWithFee = name === "claim_session_payment_with_platform_fee";
      if (claimWithFee && h.world === "0597 not applied") return { data: null, error: { code: "PGRST202" } };
      h.writes.push(`rpc ${claimWithFee ? "claim_session_payment_charge_attempt" : name}`);
      const a = h.rows.payment_charge_attempts as Rec;
      if (claimWithFee || name === "claim_session_payment_charge_attempt") { a.status = "pending_stripe"; return { data: [{ ...a, result: "claimed", attempt_id: a.id, status_before_claim: "ready", updated_at: new Date().toISOString() }], error: null }; }
      if (name === "claim_stripe_event") return { data: [{ already_processed: false, currently_processing_elsewhere: false, claimed_by_this_request: true, claim_token: "claim-1" }], error: null };
      if (name === "reconcile_bound_payment_event") { Object.assign(a, { refund_status: "succeeded", stripe_refund_id: "re_1", refund_amount_cents: 22500, refunded_at: "2026-12-23T00:00:00.000Z" }); return { data: [{ result: "reconciled" }], error: null }; }
      return { data: [{ result: "ok" }], error: null };
    },
  }),
}));
const STUDIO = "11111111-1111-4111-8111-111111111111", CLIENT = "22222222-2222-4222-8222-222222222222", ATTEMPT = "33333333-3333-4333-8333-333333333333", OWNER = "44444444-4444-4444-8444-444444444444";
const arrange = (world: string, status: "ready" | "succeeded", live: boolean) => {
  const card = { stripe_livemode: live, stripe_account_id: "acct_test", stripe_customer_id: "cus_test", stripe_payment_method_id: "pm_test", card_authorization_signature_id: "sig-1", client_id: CLIENT, studio_id: STUDIO };
  Object.assign(h, { live, world, stripe: [], alerts: [], writes: [], reads: [] });
  h.rows = {
    payment_charge_attempts: {
      ...card, id: ATTEMPT, charge_reason: "session_payment", session_id: "55555555-5555-4555-8555-555555555555", appointment_id: "66666666-6666-4666-8666-666666666666", amount_cents: 22500, currency: "cad", status,
      client_payment_method_id: "cpm-1", stripe_payment_intent_id: status === "ready" ? null : "pi_1", stripe_charge_id: status === "ready" ? null : "ch_1", charged_at: status === "ready" ? null : "2026-12-20T00:00:00.000Z",
      stripe_idempotency_key: null, refund_status: null, refund_amount_cents: null, refunded_at: null, stripe_refund_id: null, stripe_refund_status: null, stripe_refund_event_created: null,
      stripe_refund_event_id: null, refund_failure_code: null, refund_failure_message_safe: null, visit_bill_id: null, receipt_status: null, updated_at: "2026-12-23T00:00:00.000Z",
      ...(world === "0597 not applied" ? {} : { platform_fee_cents: null, platform_fee_refunded_cents: null }),
    },
    client_payment_methods: { ...card, id: "cpm-1", status: "active" },
    studio_payment_settings: { studio_id: STUDIO, stripe_account_status: "enabled", stripe_charges_enabled: true, stripe_account_id: "acct_test", stripe_livemode: live, stripe_account_country: "CA", platform: "CA" },
    studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
    client_stripe_customers: { stripe_customer_id: "cus_test" },
    practitioners: { id: OWNER, role: "owner", active: true },
    studio_platform_fee_settings: world === "prepared, not accepted" || world === "accepted, not enabled" ? { enabled: false, fee_bps: 50 } : null,
    studio_platform_fee_acceptances: world === "accepted, not enabled" ? { accepted_at: "2026-12-23T00:00:00Z" } : null,
  };
};
const WORLDS = ["no row", "prepared, not accepted", "accepted, not enabled", "0597 not applied", "fee reads fail", "fee reads throw", "fee reads never answer"];
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const record = (result: unknown) => plain({ result, stripe: h.stripe, alerts: h.alerts, writes: h.writes, reads: h.reads });
const partlyRefunded = { object: "charge", id: "ch_1", currency: "cad", livemode: false, amount: 22500, amount_refunded: 4000, refunded: false, payment_intent: "pi_1", customer: "cus_test", metadata: {}, refunds: { data: [], has_more: false } };
const refundOfIt = { object: "refund", id: "re_9", currency: "cad", amount: 4000, status: "succeeded", charge: "ch_1", payment_intent: "pi_1", metadata: {}, created: 1_700_000_000 };
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test"; process.env.STRIPE_SECRET_KEY = "sk_test_x";
});

const EXPECTED = {
  charge: {
    result: {"ok":true,"outcome":"succeeded","stripePaymentIntentId":"pi_1","stripeChargeId":"ch_1","committedNow":true,"concurrentlyReconciled":false},
    stripe: [["paymentIntents.create",{"amount":22500,"currency":"cad","customer":"cus_test","payment_method":"pm_test","confirm":true,"off_session":true,"description":"desc","metadata":{"hone_studio_id":"11111111-1111-4111-8111-111111111111","hone_client_id":"22222222-2222-4222-8222-222222222222","hone_session_id":"55555555-5555-4555-8555-555555555555","hone_appointment_id":"66666666-6666-4666-8666-666666666666","hone_session_payment_charge_attempt_id":"33333333-3333-4333-8333-333333333333","hone_charge_reason":"session_payment","hone_card_authorization_signature_id":"sig-1","hone_environment":"live"}},{"stripeAccount":"acct_test","idempotencyKey":"hone:session_payment:33333333-3333-4333-8333-333333333333:v1"}]],
    alerts: [],
    writes: ["rpc claim_session_payment_charge_attempt","payment_charge_attempts: charged_at,failed_at,failure_code,failure_message_safe,status,stripe_charge_id,stripe_payment_intent_id,stripe_status"],
    reads: ["payment_charge_attempts","client_payment_methods","studio_payment_settings","client_stripe_customers","studio_payment_jurisdictions","studio_payment_settings","sessions","payment_charge_attempts","studio_payment_jurisdictions","studio_payment_settings"],
  },
  fullRefund: {
    result: {"ok":true,"outcome":"succeeded","stripeRefundId":"re_1","refundedAt":"string","refundAmountCents":22500},
    stripe: [["refunds.create",{"charge":"ch_1","amount":22500,"metadata":{"hone_payment_charge_attempt_id":"33333333-3333-4333-8333-333333333333","hone_studio_id":"11111111-1111-4111-8111-111111111111","hone_client_id":"22222222-2222-4222-8222-222222222222","hone_charge_reason":"session_payment","hone_environment":"live"}},{"stripeAccount":"acct_test","idempotencyKey":"hone:payment_refund:33333333-3333-4333-8333-333333333333:v1"}]],
    alerts: [],
    writes: ["payment_charge_attempts: refund_amount_cents,refund_failure_code,refund_failure_message_safe,refund_idempotency_key,refund_initiated_by_practitioner_id,refund_internal_note,refund_status,refunded_at","rpc reconcile_bound_payment_event"],
    reads: ["payment_charge_attempts","practitioners","payment_charge_attempts"],
  },
  partialRefund: {
    result: {"outcome":"succeeded","message":"Refund recorded."},
    stripe: [["refunds.create",{"charge":"ch_1","amount":4000,"metadata":{"hone_payment_refund_id":"rf-1","hone_payment_charge_attempt_id":"33333333-3333-4333-8333-333333333333","hone_studio_id":"11111111-1111-4111-8111-111111111111","hone_charge_reason":"session_payment","hone_environment":"live"}},{"stripeAccount":"acct_test","idempotencyKey":"hone:payment_refund:rf-1"}]],
    alerts: [],
    writes: ["rpc record_refund_sent","rpc finish_payment_refund"],
    reads: ["payment_charge_attempts"],
  },
  "charge.refunded": {
    result: {"status":200,"body":{"ok":true}},
    stripe: [],
    alerts: ["billed_refund_unplaceable"],
    writes: ["rpc claim_stripe_event","rpc flag_payment_refund_review","rpc mark_stripe_event_processed"],
    reads: ["studio_payment_settings","payment_charge_attempts"],
  },
  "refund.updated": {
    result: {"status":200,"body":{"ok":true}},
    stripe: [],
    alerts: [],
    writes: ["rpc claim_stripe_event","rpc reconcile_bound_payment_event","rpc mark_stripe_event_processed"],
    reads: ["studio_payment_settings","payment_charge_attempts"],
  },
  "charge.dispute.closed": {
    result: {"status":200,"body":{"ok":true}},
    stripe: [],
    alerts: [],
    writes: ["rpc claim_stripe_event","rpc mark_stripe_event_processed"],
    reads: ["studio_payment_settings","payment_charge_attempts"],
  },
};

// Whether the payment of a closed dispute carried a fee must be known, so an unreadable payment is answered with an error and Stripe sends the event again.
const UNREADABLE_DISPUTE = { ...EXPECTED["charge.dispute.closed"], result: { status: 500, body: expect.anything() }, writes: ["rpc claim_stripe_event", expect.stringMatching(/^rpc (release|fail)/)], alerts: expect.anything() };

// Off is how this ships. On is a platform where another studio already pays the fee.
describe.each(["", "on"])("Hone's fee switch is %j", (feeSwitch) => {
  beforeEach(() => vi.stubEnv("HONE_PLATFORM_FEE", feeSwitch));
  afterEach(() => vi.unstubAllEnvs());
  describe.each(WORLDS)("a Canadian studio without an enabled fee (%s)", (world) => {
    it.each([true, false])("a card payment (live %s)", async (live) => {
      arrange(world, "ready", live);
      const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");
      const result = await runSessionPaymentCharge({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: OWNER } as never);
      const seen = JSON.stringify(record(result)).replaceAll('"hone_environment":"test"', '"hone_environment":"live"');
      expect(JSON.parse(seen)).toEqual(EXPECTED.charge);
    });
    it("a full refund", async () => {
      arrange(world, "succeeded", true);
      const { refundPaymentChargeAttempt } = await import("@/lib/billing/payment-refund");
      const result = await refundPaymentChargeAttempt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: OWNER });
      expect(record({ ...result, refundedAt: "refundedAt" in result && typeof result.refundedAt })).toEqual(EXPECTED.fullRefund);
    });
    it("a partial refund", async () => {
      arrange(world, "succeeded", true);
      const { refundCardPaymentPartial } = await import("@/lib/billing/payment-partial-refund");
      const result = await refundCardPaymentPartial({ row: { id: "rf-1", studioId: STUDIO, attemptId: ATTEMPT, amountCents: 4000, status: "pending_stripe", source: "hone", requestedAt: new Date().toISOString(), stripeRefundId: null }, feeReturnedCents: null });
      expect(record(result)).toEqual(EXPECTED.partialRefund);
    });
    it.each([["charge.refunded", partlyRefunded], ["refund.updated", refundOfIt], ["charge.dispute.closed", { object: "dispute", id: "dp_1", currency: "cad", charge: "ch_1", status: "lost", amount: 22500 }]] as const)("the event %s", async (type, object) => {
      arrange(world, "succeeded", false);
      h.event = { id: "evt_1", type, account: "acct_test", livemode: false, created: 1_700_000_000, data: { object } };
      const { POST } = await import("@/app/api/stripe/webhook/route");
      const res = await POST(new Request("https://hone.care/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": "sig" }, body: "{}" }));
      expect(record({ status: res.status, body: await res.json() })).toEqual(type === "charge.dispute.closed" && world === "fee reads fail" ? UNREADABLE_DISPUTE : EXPECTED[type]);
    });
  });
});
