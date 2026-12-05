import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpsAlertInput } from "@/lib/ops/alerts";

// PAY-WEBHOOK-01. DURABLE EVENT LOSS ON A FAILED STUDIO-BINDING READ.
//
// THE BUG THIS EXISTS TO PREVENT
// The route resolves which studio owns a connected account by reading
// studio_payment_settings. That read discarded its PostgREST error, so a
// database failure and a genuine "this account belongs to no studio" both
// produced studioId = null. With a null studio the account.updated /
// capability.updated arm returns `unboundAccount` WITHOUT syncing, the route
// marks the event processed, and answers 200. Stripe treats 200 as terminal and
// never redelivers, so the local Connect status keeps whatever it last held --
// including charges_enabled = true after Stripe had disabled charges.
//
// These are BEHAVIOURAL, not source pins. The previous coverage for this route
// was entirely readFileSync + regex, which is exactly why the defect survived:
// a source pin cannot observe that mark_stripe_event_processed was called.

const CONSTRUCT_EVENT = vi.fn();
const RECORD_OPS_ALERT = vi.fn<(input: OpsAlertInput) => Promise<void>>(async () => {});
const NOTIFY_CRITICAL_OPS_ALERT = vi.fn(async () => {});
const CAPTURE_EVENT = vi.fn();
const ACCOUNTS_RETRIEVE = vi.fn();
const PAYMENT_METHOD_RETRIEVE = vi.fn();
const REFUNDS_LIST = vi.fn();
const ENSURE_CARD_NOTIFICATION = vi.fn(async () => ({ eventType: "card_added", deduped: false }));

vi.mock("@/lib/stripe/server", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/stripe/server")>();
  return {
    ...actual,
    getStripe: () => ({
      webhooks: { constructEvent: CONSTRUCT_EVENT },
      accounts: { retrieve: ACCOUNTS_RETRIEVE },
      paymentMethods: { retrieve: PAYMENT_METHOD_RETRIEVE },
      refunds: { list: REFUNDS_LIST },
    }),
  };
});
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: NOTIFY_CRITICAL_OPS_ALERT }));
// Execute the real alert writer/redactor/critical-dispatch decision; stub only
// its final operator-email transport. Positive genuine-error controls below
// prove these durable-row and email detectors actually fire.
vi.mock("@/lib/ops/alerts", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/ops/alerts")>();
  return { ...actual, recordOpsAlert: async (input: OpsAlertInput) => {
    await RECORD_OPS_ALERT(input);
    await actual.recordOpsAlert(input);
  } };
});
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: CAPTURE_EVENT }));
vi.mock("@/lib/billing/card-change-notification", () => ({ ensureCardChangeNotification: ENSURE_CARD_NOTIFICATION }));

const ADMIN = { current: null as ReturnType<typeof makeAdmin> | null };
// W-O1: an ops_alerts insert that FAILS, as PostgREST reports it (an error
// result, not a throw). Null means the insert succeeds.
const OPS_INSERT_ERROR = { current: null as null | { code: string; message: string } };
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ADMIN.current!.admin,
}));

type ReadResult = { data: unknown; error: unknown };

/**
 * Fake admin client that records every rpc() by name. Reads are queued PER
 * TABLE because studio_payment_settings is read twice on the account arm (the
 * studio binding, then preserve-first-completion) and the two must be able to
 * fail independently.
 */
function makeAdmin(reads: Record<string, ReadResult[]>, rpcs: Record<string, ReadResult | Error | ((args: Record<string, unknown>) => ReadResult)> = {}) {
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const eqCalls: Array<{ table: string; column: string; value: unknown }> = [];
  const updateCalls: Array<{ table: string; payload: Record<string, unknown> }> = [];
  let observedAttempt: Record<string, unknown> | undefined;
  const opsRows: Array<Record<string, unknown>> = [];
  const admin = {
    from(table: string) {
      let update: Record<string, unknown> | null = null;
      const q = {
        select: () => update ? Promise.resolve({ data: [{ id: "attempt-1" }], error: null }) : q,
        insert: async (payload: Record<string, unknown>) => {
          if (table !== "ops_alerts") throw new Error("Unexpected insert table");
          if (OPS_INSERT_ERROR.current) return { error: OPS_INSERT_ERROR.current };
          opsRows.push(payload); return { error: null };
        },
        update: (payload: Record<string, unknown>) => {
          update = payload; updateCalls.push({ table, payload }); return q;
        },
        in: () => q,
        or: () => q,
        is: () => q,
        eq: (column: string, value: unknown) => {
          eqCalls.push({ table, column, value });
          return q;
        },
        maybeSingle: async (): Promise<ReadResult> => {
          const result = reads[table]?.shift() ?? { data: null, error: null };
          if (table === "payment_charge_attempts" && result.data && typeof result.data === "object") observedAttempt = result.data as Record<string, unknown>;
          return result;
        },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>): Promise<ReadResult> {
      rpcCalls.push({ name, args });
      const configured = rpcs[name];
      const result = typeof configured === "function" ? configured(args) : configured;
      if (result instanceof Error) throw result;
      if (result) return result;
      // A legacy visit: the billed-payment review flag answers not_billed and the older path runs unchanged.
      if (name === "flag_payment_refund_review") return { data: [{ result: "not_billed" }], error: null };
      // Like the real 0214 RPC for a bound account: the observation persists.
      // A reply that stored nothing now fails the event (#1035 P2), so a
      // healthy-path test must not inherit a null reply by default.
      if (name === "record_stripe_account_jurisdiction") {
        return { data: [{ out_result: "recorded", out_account_country: args.p_country,
          out_payment_country: args.p_country, out_matches: true }], error: null };
      }
      if (name === "reconcile_bound_payment_event") {
        const row = observedAttempt;
        const object = args.p_object as Record<string, unknown>;
        const matches = row && args.p_attempt_id === row.id && args.p_studio_id === row.studio_id
          && args.p_stripe_account_id === row.stripe_account_id && args.p_livemode === row.stripe_livemode
          && object.customer_id === row.stripe_customer_id && object.payment_intent_id === row.stripe_payment_intent_id
          && object.amount_cents === row.amount_cents && object.currency === row.currency
          && (!row.stripe_charge_id || object.charge_id === row.stripe_charge_id);
        if (!matches) return { data: [{ result: "identity_mismatch" }], error: null };
        const statusBefore = row.status;
        if (args.p_event_type === "payment_intent.succeeded") {
          Object.assign(row, { status: "succeeded", stripe_charge_id: object.charge_id });
          return { data: [{ result: "reconciled", status_before: statusBefore }], error: null };
        }
        if (args.p_event_type === "charge.refunded") {
          if (typeof object.refund_id !== "string" || object.refund_status !== "succeeded"
              || object.refund_amount_cents !== row.amount_cents || object.refund_currency !== row.currency
              || object.refund_charge_id !== row.stripe_charge_id) return { data: [{ result: "refund_evidence_refused" }], error: null };
          const payload = { refund_status: "succeeded", stripe_refund_id: object.refund_id,
            refund_amount_cents: object.refund_amount_cents, refunded_at: "2026-10-21T04:00:00Z" };
          updateCalls.push({ table: "payment_charge_attempts", payload }); Object.assign(row, payload);
          return { data: [{ result: "reconciled", status_before: statusBefore }], error: null };
        }
        if (args.p_event_type !== "payment_intent.payment_failed") throw new Error("unexpected bound event in route fixture");
        if (!["ready", "pending_stripe"].includes(String(row.status))) return { data: [{ result: "zero_rows" }], error: null };
        const payload = { status: "failed", failed_at: "2026-10-21T04:00:00Z",
          failure_code: object.failure_code, failure_message_safe: object.failure_message_safe };
        updateCalls.push({ table: "payment_charge_attempts", payload });
        Object.assign(row, payload);
        return { data: [{ result: "reconciled", status_before: statusBefore }], error: null };
      }
      return { data: null, error: null };
    },
  };
  return { admin, rpcCalls, eqCalls, updateCalls, opsRows };
}

const CLAIM_OK = {
  data: [
    {
      already_processed: false,
      currently_processing_elsewhere: false,
      claimed_by_this_request: true,
      claim_token: "claim-token-1",
    },
  ],
  error: null,
};

const ACCOUNT_OBJECT = {
  id: "acct_test_1",
  charges_enabled: false,
  payouts_enabled: false,
  details_submitted: true,
  requirements: { currently_due: ["x"], eventually_due: [], disabled_reason: "requirements.past_due" },
  capabilities: { card_payments: "inactive", transfers: "inactive" },
};

function accountEvent(type = "account.updated") {
  return {
    id: "evt_1",
    type,
    account: "acct_test_1",
    livemode: false,
    data: { object: ACCOUNT_OBJECT },
  };
}

function post(body = JSON.stringify({ any: "body" }), signature = "sig") {
  return new Request("https://hone.care/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": signature },
    body,
  });
}

async function callRoute(request = post()) {
  const mod = await import("@/app/api/stripe/webhook/route");
  return mod.POST(request);
}

beforeEach(() => {
  vi.resetModules();
  OPS_INSERT_ERROR.current = null;
  CONSTRUCT_EVENT.mockReset();
  RECORD_OPS_ALERT.mockClear();
  NOTIFY_CRITICAL_OPS_ALERT.mockClear();
  CAPTURE_EVENT.mockClear();
  ACCOUNTS_RETRIEVE.mockReset();
  PAYMENT_METHOD_RETRIEVE.mockReset();
  ENSURE_CARD_NOTIFICATION.mockReset();
  ENSURE_CARD_NOTIFICATION.mockResolvedValue({ eventType: "card_added", deduped: false });
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
});
afterEach(() => vi.clearAllMocks());

const names = (calls: Array<{ name: string }>) => calls.map((c) => c.name);

describe("PAY-WEBHOOK-01: a failed studio-binding read must not be an unbound account", () => {
  it("1. a successful binding still syncs the account and marks the event processed", async () => {
    CONSTRUCT_EVENT.mockReturnValue(accountEvent());
    ADMIN.current = makeAdmin(
      {
        studio_payment_settings: [
          { data: { studio_id: "studio-1" }, error: null },
          { data: { stripe_onboarding_completed_at: "2026-01-01T00:00:00Z" }, error: null },
        ],
      },
      { claim_stripe_event: CLAIM_OK },
    );
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(names(ADMIN.current.rpcCalls)).toContain("sync_studio_account_status");
    expect(names(ADMIN.current.rpcCalls)).toContain("mark_stripe_event_processed");
  });

  it("2. a genuinely unbound account is still recorded and acknowledged, without syncing", async () => {
    CONSTRUCT_EVENT.mockReturnValue(accountEvent());
    // Query SUCCEEDED with zero rows. This must keep its existing behaviour.
    ADMIN.current = makeAdmin(
      { studio_payment_settings: [{ data: null, error: null }] },
      { claim_stripe_event: CLAIM_OK },
    );
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(names(ADMIN.current.rpcCalls)).not.toContain("sync_studio_account_status");
    // Still terminal: an unbound account is a real answer, not a failure.
    expect(names(ADMIN.current.rpcCalls)).toContain("mark_stripe_event_processed");
  });

  it("3. a DATABASE ERROR on the binding read cannot masquerade as unbound", async () => {
    CONSTRUCT_EVENT.mockReturnValue(accountEvent());
    ADMIN.current = makeAdmin(
      {
        studio_payment_settings: [
          { data: null, error: { code: "57014", message: "statement timeout" } },
        ],
      },
      { claim_stripe_event: CLAIM_OK },
    );
    const res = await callRoute();
    // Retryable failure, not a 2xx acknowledgement.
    expect(res.status).toBe(500);
  });

  it("4. THE DURABLE-LOSS INVARIANT: the event is never marked processed after that failure", async () => {
    CONSTRUCT_EVENT.mockReturnValue(accountEvent());
    ADMIN.current = makeAdmin(
      {
        studio_payment_settings: [
          { data: null, error: { code: "57014", message: "statement timeout" } },
        ],
      },
      { claim_stripe_event: CLAIM_OK },
    );
    await callRoute();
    const called = names(ADMIN.current.rpcCalls);
    expect(called).not.toContain("mark_stripe_event_processed");
    // Nothing is recorded at all: the failure is raised BEFORE the claim, so the
    // next delivery starts from a clean slate.
    expect(called).not.toContain("claim_stripe_event");
    // And the stale local status was never touched.
    expect(called).not.toContain("sync_studio_account_status");
  });

  it("5. a failed preserve-first-completion read releases the claim and stays retryable", async () => {
    CONSTRUCT_EVENT.mockReturnValue(accountEvent());
    ADMIN.current = makeAdmin(
      {
        studio_payment_settings: [
          { data: { studio_id: "studio-1" }, error: null },
          { data: null, error: { code: "57014", message: "statement timeout" } },
        ],
      },
      { claim_stripe_event: CLAIM_OK },
    );
    const res = await callRoute();
    expect(res.status).toBe(500);
    const called = names(ADMIN.current.rpcCalls);
    // The retry/release path is reachable...
    expect(called).toContain("release_stripe_event_claim_with_error");
    // ...and the event is NOT terminal, and the status was NOT overwritten with
    // a fabricated first-completion timestamp.
    expect(called).not.toContain("mark_stripe_event_processed");
    expect(called).not.toContain("sync_studio_account_status");
  });

  it("6. no Stripe API call is made on the failure path", async () => {
    CONSTRUCT_EVENT.mockReturnValue(accountEvent());
    ADMIN.current = makeAdmin(
      {
        studio_payment_settings: [
          { data: null, error: { code: "57014", message: "statement timeout" } },
        ],
      },
      { claim_stripe_event: CLAIM_OK },
    );
    await callRoute();
    expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
  });

  it("7. the binding read stays scoped to THIS event's Stripe mode", async () => {
    CONSTRUCT_EVENT.mockReturnValue({ ...accountEvent(), livemode: true });
    ADMIN.current = makeAdmin(
      { studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }] },
      { claim_stripe_event: CLAIM_OK },
    );
    await callRoute();
    const modeFilter = ADMIN.current.eqCalls.find(
      (c) => c.table === "studio_payment_settings" && c.column === "stripe_livemode",
    );
    expect(modeFilter?.value).toBe(true);
  });

  it("8. other event families are unaffected by a HEALTHY binding read", async () => {
    CONSTRUCT_EVENT.mockReturnValue({
      id: "evt_2",
      type: "payment_intent.succeeded",
      account: "acct_test_1",
      livemode: false,
      data: { object: { id: "pi_1", metadata: {}, latest_charge: null } },
    });
    ADMIN.current = makeAdmin(
      {
        studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
        payment_charge_attempts: [{ data: null, error: null }],
      },
      { claim_stripe_event: CLAIM_OK },
    );
    const res = await callRoute();
    // No match for the PI is a legitimate terminal answer for that family.
    expect(res.status).toBe(200);
    expect(names(ADMIN.current.rpcCalls)).toContain("mark_stripe_event_processed");
  });
});

// PAY-001: signature verification authenticates Stripe, not this attempt's owner.
describe("PAY-001 durable payment event identity", () => {
  const attempt = {
    id: "attempt-1", studio_id: "studio-1", client_id: "client-1",
    charge_reason: "session_payment", status: "pending_stripe",
    stripe_account_id: "acct_test_1", stripe_customer_id: "cus_1",
    stripe_livemode: false, stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1",
    amount_cents: 5000, currency: "cad", charged_at: null,
    refund_status: null, refund_amount_cents: null, refunded_at: null, stripe_refund_id: null,
  };
  function prepare(overrides: Record<string, unknown> = {}, commandResult = "zero_rows") {
    CONSTRUCT_EVENT.mockReturnValue({
      id: "evt_payment_1", type: "payment_intent.succeeded", account: "acct_test_1", livemode: false,
      data: { object: { id: "pi_1", customer: "cus_1", amount: 5000, currency: "cad", latest_charge: "ch_1",
        metadata: { hone_payment_charge_attempt_id: "attempt-1" } } },
    });
    ADMIN.current = makeAdmin({
      studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: { ...attempt, ...overrides }, error: null }],
    }, { claim_stripe_event: CLAIM_OK, reconcile_bound_payment_event: { data: [{ result: commandResult }], error: null } });
  }
  it.each([
    ["account", { stripe_account_id: "acct_other" }],
    ["studio", { studio_id: "studio-other" }],
    ["customer", { stripe_customer_id: "cus_other" }],
    ["payment intent", { stripe_payment_intent_id: "pi_other" }],
    ["charge", { stripe_charge_id: "ch_other" }],
    ["missing original intent on a terminal row", { stripe_payment_intent_id: null, status: "failed" }],
    ["missing original customer", { stripe_customer_id: null }],
  ] as const)("refuses a signed event resolving to a different %s", async (_label, overrides) => {
    prepare(overrides);
    const response = await callRoute();
    expect(response.status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
  });
  it.each(["payment_intent.succeeded", "charge.refunded"])("pending %s preserves delivery while only an original binding is missing", async (type) => {
    prepare(type === "charge.refunded" ? { stripe_charge_id: null } : { stripe_payment_intent_id: null });
    if (type === "charge.refunded") CONSTRUCT_EVENT.mockReturnValue({ id: "evt_payment_1", type, account: "acct_test_1", livemode: false,
      data: { object: { id: "ch_1", payment_intent: "pi_1", customer: "cus_1", amount: 5000, currency: "cad", metadata: { hone_payment_charge_attempt_id: "attempt-1" } } } });
    expect((await callRoute()).status).toBe(500);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    expect(ADMIN.current!.rpcCalls).toContainEqual({ name: "release_stripe_event_claim_with_error", args: {
      p_event_id: "evt_payment_1", p_claim_token: "claim-token-1", p_error: "stripe_webhook_payment_original_binding_pending",
    } });
    expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
    expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
  });
  it("a locked-command identity refusal after the application read remains processed without a receipt", async () => {
    prepare({}, "identity_mismatch");
    const response = await callRoute();
    expect(response.status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_bound_command_refused" }));
  });
  it("allows a genuinely matching event to reach the existing locked command", async () => {
    prepare();
    const response = await callRoute();
    expect(response.status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).toContain("reconcile_bound_payment_event");
    expect(ADMIN.current!.eqCalls).toEqual(expect.arrayContaining([
      { table: "payment_charge_attempts", column: "studio_id", value: "studio-1" },
      { table: "payment_charge_attempts", column: "stripe_account_id", value: "acct_test_1" },
      { table: "payment_charge_attempts", column: "stripe_livemode", value: false },
    ]));
  });
});

describe("PAY-002 signed refund status wiring", () => {
  function prepareRefund(status: string, attemptOverride: Record<string, unknown> = {}, refundOverride: Record<string, unknown> = {}) {
    CONSTRUCT_EVENT.mockReturnValue({ id: "evt_refund_1", created: 1770000000,
      type: "refund.updated", account: "acct_test_1", livemode: false,
      data: { object: { id: "re_1", charge: "ch_1", payment_intent: "pi_1", amount: 5000,
        currency: "cad", status, metadata: { hone_payment_charge_attempt_id: "attempt-1" }, ...refundOverride } },
    });
    ADMIN.current = makeAdmin({
      studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: { id: "attempt-1", studio_id: "studio-1", client_id: "client-1",
        charge_reason: "session_payment", status: "succeeded", stripe_livemode: false,
        stripe_account_id: "acct_test_1", stripe_customer_id: "cus_original",
        stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1", amount_cents: 5000,
        currency: "cad", refund_status: "pending_stripe", stripe_refund_id: "re_1", ...attemptOverride }, error: null }],
    }, { claim_stripe_event: CLAIM_OK, reconcile_bound_payment_event: { data: [{ result: "refund_pending" }], error: null } });
  }
  // Codex P1 on #1827: a PARTIAL refund's status event ($40 of a $50 payment) must reach the locked command (it updates or closes the review), not be refused as a money mismatch.
  it.each(["succeeded", "failed", "canceled", "pending"])("a partial refund (%s) of the payment reaches the ordered command with its own amount", async (status) => {
    prepareRefund(status, {}, { amount: 4000 });
    const response = await callRoute();
    expect(response.status).toBe(200);
    const command = ADMIN.current!.rpcCalls.find((call) => call.name === "reconcile_bound_payment_event");
    expect(command?.args).toMatchObject({ p_object: { refund_status: status, refund_amount_cents: 4000, refund_currency: "cad" } });
  });
  it.each([["above the payment", { amount: 5001 }], ["zero", { amount: 0 }], ["another currency", { currency: "usd" }]] as const)("a refund amount or currency that does not fit the payment (%s) is still refused: nothing is reconciled", async (_n, override) => {
    prepareRefund("succeeded", {}, override as Record<string, unknown>);
    await callRoute();
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
  });
  it.each(["pending", "requires_action", "succeeded", "failed", "canceled"])("passes actual %s and immutable original identity to the ordered command", async (status) => {
    prepareRefund(status);
    const response = await callRoute();
    expect(response.status).toBe(200);
    const command = ADMIN.current!.rpcCalls.find((call) => call.name === "reconcile_bound_payment_event");
    expect(command?.args).toMatchObject({ p_event_id: "evt_refund_1", p_event_type: "refund.updated",
      p_studio_id: "studio-1", p_stripe_account_id: "acct_test_1", p_livemode: false,
      p_object: { refund_id: "re_1", refund_status: status, refund_amount_cents: 5000,
        refund_currency: "cad", refund_charge_id: "ch_1", payment_intent_id: "pi_1",
        customer_id: "cus_original", evidence_kind: "signed_event", event_created: 1770000000 } });
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
  });
  it("refuses a provider-supplied customer that conflicts with the original payment", async () => {
    prepareRefund("succeeded", {}, { customer: "cus_other" });
    expect((await callRoute()).status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
  });
  it.each([{ stripe_account_id: "acct_other" }, { stripe_payment_intent_id: "pi_other" }, { stripe_charge_id: "ch_other" }, { stripe_customer_id: null }])(
    "refuses a signed status event with conflicting/missing original identity: %j", async (overrides) => {
      prepareRefund("succeeded", overrides);
      expect((await callRoute()).status).toBe(200);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    },
  );
});

// PAY-006 app half only: the allocated SQL command must order under its lock.
describe("PAY-006 signed setup success ordering orchestration", () => {
  function prepareSetup(outcome = "inserted", eventOverride: Record<string, unknown> = {}, cardId: string | null = ["inserted", "idempotent"].includes(outcome) ? "card-1" : null, existingCard: Record<string, unknown> | null = null) {
    const setupEvent = { id: "evt_setup_success", created: 1770000200,
      type: "setup_intent.succeeded", account: "acct_test_1", livemode: false,
      data: { object: { id: "seti_old_created_late_completed", status: "succeeded", livemode: false, created: 1600000000,
        customer: "cus_1", payment_method: "pm_1",
        metadata: { hone_studio_id: "studio-1", hone_client_id: "client-1",
          hone_card_authorization_signature_id: "signature-1", success_event_created: "9999999999" } } },
      ...eventOverride,
    };
    CONSTRUCT_EVENT.mockReturnValue(setupEvent);
    PAYMENT_METHOD_RETRIEVE.mockResolvedValue({ id: "pm_1", livemode: false, type: "card", customer: "cus_1",
      card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 } });
    ADMIN.current = makeAdmin({
      studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      client_stripe_customers: [{ data: { client_id: "client-1", studio_id: "studio-1", stripe_account_id: "acct_test_1", stripe_livemode: false }, error: null }],
      client_consent_signatures: [{ data: { id: "signature-1" }, error: null }],
      client_payment_methods: [{ data: existingCard, error: null }],
    }, { claim_stripe_event: CLAIM_OK,
      save_client_card_on_file: { data: [{ outcome: "inserted", card_id: "would-overwrite-newer-card", previous_card_id: "newer-card" }], error: null },
      save_client_card_on_file_ordered: { data: [{ outcome, card_id: cardId, previous_card_id: null }], error: null },
    });
    return setupEvent;
  }
  it("passes signed success completion identity/time, not SetupIntent issuance or metadata time", async () => {
    prepareSetup();
    expect((await callRoute()).status).toBe(200);
    const command = ADMIN.current!.rpcCalls.find((call) => call.name === "save_client_card_on_file_ordered");
    expect(command?.args).toMatchObject({ p_success_event_id: "evt_setup_success", p_success_event_created: 1770000200,
      p_stripe_setup_intent_id: "seti_old_created_late_completed", p_studio_id: "studio-1", p_client_id: "client-1",
      p_stripe_account_id: "acct_test_1", p_stripe_livemode: false, p_stripe_customer_id: "cus_1" });
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("save_client_card_on_file");
    expect(ENSURE_CARD_NOTIFICATION).toHaveBeenCalledTimes(1);
  });
  it.each(["stale_event", "ambiguous_event_order"])("%s preserves selection and never advertises a saved card", async (outcome) => {
    prepareSetup(outcome);
    expect((await callRoute()).status).toBe(200);
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
    expect(CAPTURE_EVENT).not.toHaveBeenCalled();
    const processed = ADMIN.current!.rpcCalls.find((call) => call.name === "mark_stripe_event_processed");
    expect(processed?.args).toMatchObject({ p_payload_summary: { terminalRejection: true, rejected: outcome } });
  });
  it("legacy unknown active chronology stays retryable without guessing or notifying", async () => {
    prepareSetup("unknown_event_order");
    expect((await callRoute()).status).toBe(500);
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
    expect(CAPTURE_EVENT).not.toHaveBeenCalled();
  });
  it.each([undefined, null, -1, 1770000200.5, Number.MAX_SAFE_INTEGER + 1])("invalid signed success time %s cannot fall back to issuance/arrival", async (created) => {
    prepareSetup("inserted", { created });
    expect((await callRoute()).status).toBe(500);
    expect(PAYMENT_METHOD_RETRIEVE).not.toHaveBeenCalled();
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("save_client_card_on_file_ordered");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("save_client_card_on_file");
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
  });
  it("a processed claim is only a transport acknowledgement, never a saved-card claim or evidence adoption", async () => {
    prepareSetup();
    const rpc = ADMIN.current!.admin.rpc;
    ADMIN.current!.admin.rpc = async (name, args) => name === "claim_stripe_event"
      ? { data: [{ already_processed: true }], error: null } : rpc(name, args);
    const response = await callRoute();
    expect(await response.json()).toEqual({ ok: true, alreadyProcessed: true });
    expect(PAYMENT_METHOD_RETRIEVE).not.toHaveBeenCalled();
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
    expect(CAPTURE_EVENT).not.toHaveBeenCalled();
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("save_client_card_on_file_ordered");
  });
  it("new app with old DB refuses and releases claim without unordered fallback", async () => {
    prepareSetup();
    const rpc = ADMIN.current!.admin.rpc;
    ADMIN.current!.admin.rpc = async (name, args) => name === "save_client_card_on_file_ordered"
      ? { data: null, error: { code: "PGRST202", message: "missing ordered command" } } : rpc(name, args);
    expect((await callRoute()).status).toBe(500);
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("save_client_card_on_file");
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
    expect(CAPTURE_EVENT).not.toHaveBeenCalled();
  });
  it("explicit signed epoch zero is valid, never a missing-time default", async () => {
    prepareSetup("inserted", { created: 0 });
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.rpcCalls.find((c) => c.name === "save_client_card_on_file_ordered")?.args.p_success_event_created).toBe(0);
  });
  it.each([
    { customer: "cus_other" }, { livemode: true }, { id: "pm_other" },
  ])("refuses retrieved PM lineage mismatch %j before persistence or notification", async (over) => {
    prepareSetup();
    PAYMENT_METHOD_RETRIEVE.mockResolvedValue({ id: "pm_1", livemode: false, customer: "cus_1", ...over,
      card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 } });
    expect((await callRoute()).status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("save_client_card_on_file_ordered");
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
    expect(CAPTURE_EVENT).not.toHaveBeenCalled();
  });
  it("an existing removed card cannot bypass ordered stale adjudication to notify", async () => {
    prepareSetup("stale_event", {}, null, { id: "removed-a", status: "removed" });
    // The legacy read would see this row and notify; the new route never reads it.
    expect((await callRoute()).status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).toContain("save_client_card_on_file_ordered");
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
  });
  it("missing signed event identity cannot admit a new selection", async () => {
    prepareSetup("inserted", { id: "" });
    expect((await callRoute()).status).toBe(500);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("save_client_card_on_file_ordered");
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
  });
  it("an unrecognized ordered result cannot advertise saved even when it carries a card id", async () => {
    prepareSetup("unrecognized_outcome", {}, "card-1");
    expect((await callRoute()).status).toBe(500);
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
    expect(CAPTURE_EVENT).not.toHaveBeenCalled();
  });
  it("passes the identity/time verified by actual SDK signature authentication", async () => {
    const event = prepareSetup();
    const payload = JSON.stringify(event);
    const webhooks = new Stripe("sk_test_synthetic_no_network").webhooks;
    const signature = webhooks.generateTestHeaderString({ payload, secret: "whsec_test" });
    CONSTRUCT_EVENT.mockImplementation((body, header, secret) => webhooks.constructEvent(body, header, secret));
    expect((await callRoute(post(payload, signature))).status).toBe(200);
    expect(ADMIN.current!.rpcCalls.find((call) => call.name === "save_client_card_on_file_ordered")?.args)
      .toMatchObject({ p_success_event_id: "evt_setup_success", p_success_event_created: 1770000200 });
  });
  it("tampering with success time after signing cannot reach any privileged operation", async () => {
    const event = prepareSetup();
    const payload = JSON.stringify(event);
    const webhooks = new Stripe("sk_test_synthetic_no_network").webhooks;
    const signature = webhooks.generateTestHeaderString({ payload, secret: "whsec_test" });
    CONSTRUCT_EVENT.mockImplementation((body, header, secret) => webhooks.constructEvent(body, header, secret));
    const tampered = payload.replace('"created":1770000200', '"created":1770000300');
    expect(tampered).not.toBe(payload);
    expect((await callRoute(post(tampered, signature))).status).toBe(400);
    expect(ADMIN.current!.rpcCalls).toEqual([]);
    expect(PAYMENT_METHOD_RETRIEVE).not.toHaveBeenCalled();
    expect(ENSURE_CARD_NOTIFICATION).not.toHaveBeenCalled();
  });
  it("the ordered command's genuine idempotent result still ensures the durable notification", async () => {
    prepareSetup("idempotent");
    expect((await callRoute()).status).toBe(200);
    expect(ENSURE_CARD_NOTIFICATION).toHaveBeenCalledTimes(1);
  });
});

describe("PAY-005 capability retrieval stays retryable", () => {
  function prepareCapability() {
    CONSTRUCT_EVENT.mockReturnValue({ id: "evt_capability_1", type: "capability.updated", account: "acct_test_1", livemode: false,
      data: { object: { id: "card_payments", object: "capability", account: "acct_test_1", status: "inactive" } } });
    ADMIN.current = makeAdmin({ studio_payment_settings: [
      { data: { studio_id: "studio-1" }, error: null },
      { data: { stripe_onboarding_completed_at: null }, error: null },
    ] }, { claim_stripe_event: CLAIM_OK });
  }
  it("does not acknowledge provider retrieval failure as processed", async () => {
    prepareCapability();
    ACCOUNTS_RETRIEVE.mockRejectedValue(new Error("synthetic provider unavailable"));
    const response = await callRoute();
    expect(response.status).toBe(500);
    expect(ACCOUNTS_RETRIEVE).toHaveBeenCalledWith("acct_test_1");
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("sync_studio_account_status");
  });
  it.each([false, true])("raw provider PII cannot reach console/ops/claim/response sinks (plain rejection=%s)", async (plain) => {
    prepareCapability();
    const pii = "synthetic.person@example.invalid +15555550199 123 Synthetic Street sk_test_SENSITIVE";
    const sink = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      ACCOUNTS_RETRIEVE.mockRejectedValue(plain ? { toString: () => pii } : new Error(pii));
      const response = await callRoute();
      const body = await response.text();
      expect(response.status).toBe(500);
      expect(ACCOUNTS_RETRIEVE).toHaveBeenCalledTimes(1);
      expect(ACCOUNTS_RETRIEVE).toHaveBeenCalledWith("acct_test_1");
      expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("sync_studio_account_status");
      const serializedSinks = JSON.stringify({ console: sink.mock.calls, ops: RECORD_OPS_ALERT.mock.calls,
        rpc: ADMIN.current!.rpcCalls, body });
      for (const token of [pii, "synthetic.person@example.invalid", "+15555550199", "123 Synthetic Street", "sk_test_SENSITIVE"]) {
        expect(serializedSinks).not.toContain(token);
      }
      expect(serializedSinks).toContain("capability_updated_account_retrieve_failed");
    } finally {
      sink.mockRestore();
    }
  });
  it.each(["wrong", "missing"] as const)("refuses a %s retrieved account identity without syncing or acknowledging", async (kind) => {
    prepareCapability();
    ACCOUNTS_RETRIEVE.mockResolvedValue({ ...ACCOUNT_OBJECT, id: kind === "wrong" ? "acct_other" : undefined });
    const response = await callRoute();
    const called = names(ADMIN.current!.rpcCalls);
    expect({ status: response.status, synced: called.includes("sync_studio_account_status"),
      processed: called.includes("mark_stripe_event_processed") }).toEqual({ status: 500, synced: false, processed: false });
    expect(ACCOUNTS_RETRIEVE).toHaveBeenCalledTimes(1);
    expect(ACCOUNTS_RETRIEVE).toHaveBeenCalledWith("acct_test_1");
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("sync_studio_account_status");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    expect(CAPTURE_EVENT).not.toHaveBeenCalled();
  });
  it("a healthy retrieval still synchronizes and completes the event", async () => {
    prepareCapability();
    ACCOUNTS_RETRIEVE.mockResolvedValue(ACCOUNT_OBJECT);
    expect((await callRoute()).status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).toContain("sync_studio_account_status");
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
  });
});

// PAY-001: signature verification authenticates Stripe, not this attempt's owner.
describe("PAY-001 durable payment event identity", () => {
  const attempt = {
    id: "attempt-1", studio_id: "studio-1", client_id: "client-1",
    charge_reason: "session_payment", status: "pending_stripe",
    stripe_account_id: "acct_test_1", stripe_customer_id: "cus_1",
    stripe_livemode: false, stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1",
    amount_cents: 5000, currency: "cad", charged_at: null,
    refund_status: null, refund_amount_cents: null, refunded_at: null, stripe_refund_id: null,
  };
  function prepare(overrides: Record<string, unknown> = {}) {
    CONSTRUCT_EVENT.mockReturnValue({
      id: "evt_payment_1", type: "payment_intent.succeeded", account: "acct_test_1", livemode: false,
      data: { object: { id: "pi_1", customer: "cus_1", amount: 5000, currency: "cad", latest_charge: "ch_1",
        metadata: { hone_payment_charge_attempt_id: "attempt-1" } } },
    });
    ADMIN.current = makeAdmin({
      studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: { ...attempt, ...overrides }, error: null }],
    }, { claim_stripe_event: CLAIM_OK, reconcile_card_payment_succeeded: { data: [{ result: "zero_rows" }], error: null } });
  }
  it.each([
    ["account", { stripe_account_id: "acct_other" }],
    ["studio", { studio_id: "studio-other" }],
    ["customer", { stripe_customer_id: "cus_other" }],
    ["payment intent", { stripe_payment_intent_id: "pi_other" }],
    ["charge", { stripe_charge_id: "ch_other" }],
    ["missing original intent on a terminal row", { stripe_payment_intent_id: null, status: "failed" }],
    ["missing original customer", { stripe_customer_id: null }],
  ] as const)("refuses a signed event resolving to a different %s", async (_label, overrides) => {
    prepare(overrides);
    const response = await callRoute();
    expect(response.status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
  });
  it("allows a genuinely matching event to reach the existing locked command", async () => {
    prepare();
    const response = await callRoute();
    expect(response.status).toBe(200);
    expect(names(ADMIN.current!.rpcCalls)).toContain("reconcile_bound_payment_event");
    expect(ADMIN.current!.eqCalls).toEqual(expect.arrayContaining([
      { table: "payment_charge_attempts", column: "studio_id", value: "studio-1" },
      { table: "payment_charge_attempts", column: "stripe_account_id", value: "acct_test_1" },
      { table: "payment_charge_attempts", column: "stripe_livemode", value: false },
    ]));
  });
});

// Exercise all three existing payment writers through the real route. Scripted
// reads deliberately may return a row despite its filters, so the independent
// identity guard is tested too; positive cases prove the write detector works.
describe.each(["payment_intent.succeeded", "payment_intent.payment_failed", "charge.refunded"] as const)(
  "PAY-001 app-first %s binding",
  (type) => {
    function prepareBound(options: {
      row?: Record<string, unknown>;
      object?: Record<string, unknown>;
      metadata?: Record<string, string>;
      account?: string;
      studio?: string;
      resolution?: "canonical" | "legacy" | "fallback";
      rpcFailure?: Error;
    } = {}) {
      const account = options.account ?? "acct_test_1";
      const studio = options.studio ?? "studio-1";
      const row = {
        id: "attempt-1", studio_id: studio, client_id: "client-1", charge_reason: "session_payment",
        status: type === "charge.refunded" ? "succeeded" : "pending_stripe", stripe_livemode: false,
        stripe_account_id: account, stripe_customer_id: "cus_1", stripe_payment_intent_id: "pi_1",
        stripe_charge_id: "ch_1", amount_cents: 5000, currency: "cad", charged_at: null,
        refund_status: type === "charge.refunded" ? "pending_stripe" : null,
        refund_amount_cents: null, refunded_at: null, stripe_refund_id: null, ...options.row,
      };
      const metadata = options.metadata ?? (options.resolution === "fallback" ? {}
        : options.resolution === "legacy" ? { hone_session_payment_charge_attempt_id: "attempt-1" }
        : { hone_payment_charge_attempt_id: "attempt-1" });
      const object = type === "charge.refunded"
        ? { id: "ch_1", payment_intent: "pi_1", customer: "cus_1", amount: 5000, currency: "cad",
          refunded: true, amount_refunded: 5000, refunds: { data: [{ id: "re_1", object: "refund", amount: 5000, currency: "cad", status: "succeeded", charge: "ch_1", payment_intent: "pi_1" }] }, metadata, ...options.object }
        : { id: "pi_1", customer: "cus_1", amount: 5000, currency: "cad", latest_charge: "ch_1",
          ...(type === "payment_intent.payment_failed" ? { status: "requires_payment_method", last_payment_error: { type: "card_error", code: "card_declined" } } : {}),
          metadata, ...options.object };
      CONSTRUCT_EVENT.mockReturnValue({ id: "evt_payment_bound", created: 1770000000, type, account, livemode: false, data: { object } });
      ADMIN.current = makeAdmin({
        studio_payment_settings: [{ data: { studio_id: studio }, error: null }],
        payment_charge_attempts: [{ data: row, error: null }],
      }, { claim_stripe_event: CLAIM_OK,
        ...(options.rpcFailure ? { reconcile_bound_payment_event: options.rpcFailure }
          : type === "payment_intent.succeeded" ? { reconcile_bound_payment_event: { data: [{ result: "reconciled", status_before: "pending_stripe" }], error: null } } : {}) });
    }
    const writes = () => ADMIN.current!.rpcCalls.filter(({ name }) => name === "reconcile_bound_payment_event");
    it.each([
      ["another connected account", { stripe_account_id: "acct_test_2" }],
      ["another studio", { studio_id: "studio-2" }],
      ["another customer", { stripe_customer_id: "cus_other" }],
      ["another mode", { stripe_livemode: true }],
      ["another original intent", { stripe_payment_intent_id: "pi_other" }],
      ["another original charge", { stripe_charge_id: "ch_other" }],
      ["missing original intent on a terminal row", { stripe_payment_intent_id: null, status: "failed" }],
      ["missing original customer", { stripe_customer_id: null }],
      ["missing bound account", { stripe_account_id: null }],
    ] as const)("refuses %s despite a scripted row result", async (_name, row) => {
      prepareBound({ row });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toEqual([]);
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({
        severity: "critical", event: type === "payment_intent.payment_failed" && _name === "another mode"
          ? "payment_intent_failed_livemode_row_mismatch" : "stripe_webhook_payment_identity_mismatch",
      }));
    });
    it.each(["canonical", "legacy", "fallback"] as const)("matching %s resolution reaches the existing writer with all scope filters", async (resolution) => {
      prepareBound({ resolution });
      expect((await callRoute()).status).toBe(200);
      if (type === "payment_intent.succeeded") expect(writes()).toHaveLength(1);
      else {
        expect(ADMIN.current!.updateCalls).toHaveLength(1);
        expect(ADMIN.current!.updateCalls[0]).toMatchObject({ table: "payment_charge_attempts",
          payload: type === "charge.refunded" ? { refund_status: "succeeded", stripe_refund_id: "re_1" } : { status: "failed" } });
      }
      expect(ADMIN.current!.eqCalls).toEqual(expect.arrayContaining([
        { table: "payment_charge_attempts", column: "studio_id", value: "studio-1" },
        { table: "payment_charge_attempts", column: "stripe_account_id", value: "acct_test_1" },
        { table: "payment_charge_attempts", column: "stripe_livemode", value: false },
        { table: "payment_charge_attempts", column: resolution === "fallback"
          ? type === "charge.refunded" ? "stripe_charge_id" : "stripe_payment_intent_id" : "id",
          value: resolution === "fallback" ? type === "charge.refunded" ? "ch_1" : "pi_1" : "attempt-1" },
      ]));
    });
    it("early event waits for original PI persistence, then the SAME event reconciles on redelivery", async () => {
      // The existing create(confirm:true) request has claimed the attempt but
      // has not yet persisted the returned provider identity. Do not spend the
      // event while that original identity is still unavailable.
      prepareBound({ row: { status: "pending_stripe", stripe_payment_intent_id: null } });
      const first = ADMIN.current!;
      const response = await callRoute();
      const originalEnvelope = CONSTRUCT_EVENT.mock.results.at(-1)!.value;
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ ok: false });
      expect(first.updateCalls).toEqual([]);
      expect(first.opsRows).toEqual([]);
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
      expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
      expect(writes()).toEqual([]);
      expect(names(first.rpcCalls)).not.toContain("mark_stripe_event_processed");
      expect(first.rpcCalls.filter(({ name }) => name === "release_stripe_event_claim_with_error")).toEqual([
        { name: "release_stripe_event_claim_with_error", args: {
          p_event_id: "evt_payment_bound", p_claim_token: "claim-token-1",
          p_error: "stripe_webhook_payment_original_binding_pending",
        } },
      ]);
      expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();

      // A separate request writes the original binding; this retry only reads
      // it and processes the very same signed event. It creates no PI/refund.
      prepareBound();
      expect((await callRoute()).status).toBe(200);
      expect(CONSTRUCT_EVENT.mock.results.at(-1)!.value).toEqual(originalEnvelope);
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
      expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
      expect(ADMIN.current!.opsRows).toEqual([]);
      expect(writes()).toHaveLength(1);
      expect(ADMIN.current!.updateCalls).toHaveLength(type === "payment_intent.succeeded" ? 0 : 1);
      expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
    });
    it("repeated early delivery remains retryable without a binding or money write", async () => {
      for (let delivery = 0; delivery < 2; delivery++) {
        prepareBound({ row: { status: "pending_stripe", stripe_payment_intent_id: null } });
        expect((await callRoute()).status).toBe(500);
        expect(ADMIN.current!.opsRows).toEqual([]);
        expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
        expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
        expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
        expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
        expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
      }
      prepareBound();
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toHaveLength(1);
      expect(ADMIN.current!.updateCalls).toHaveLength(type === "payment_intent.succeeded" ? 0 : 1);
      expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
      expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
      expect(ADMIN.current!.opsRows).toEqual([]);
      expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
    });
    it.each([
      { stripe_account_id: "acct_other" }, { stripe_customer_id: "cus_other" },
      { stripe_livemode: true }, { stripe_charge_id: "ch_other" },
    ])("a known contradiction does not become retryable just because the PI is missing: %j", async (contradiction) => {
      prepareBound({ row: { status: "pending_stripe", stripe_payment_intent_id: null, ...contradiction } });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({
        event: type === "payment_intent.payment_failed" && "stripe_livemode" in contradiction && contradiction.stripe_livemode === true
          ? "payment_intent_failed_livemode_row_mismatch" : "stripe_webhook_payment_identity_mismatch",
      }));
    });
    it.each(["ready", "failed", "cancelled", "blocked", "succeeded"])("missing original on %s is not an in-flight binding claim", async (status) => {
      prepareBound({ row: { status, stripe_payment_intent_id: null } });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    });
    it("contradictory metadata cannot turn a missing PI into an in-flight binding claim", async () => {
      prepareBound({ row: { status: "pending_stripe", stripe_payment_intent_id: null },
        metadata: { hone_payment_charge_attempt_id: "attempt-1", hone_session_payment_charge_attempt_id: "attempt-other" } });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    });
    if (type === "charge.refunded") {
      it("pending required charge waits for its original binding without adopting the event ID", async () => {
        prepareBound({ row: { status: "pending_stripe", stripe_charge_id: null } });
        expect((await callRoute()).status).toBe(500);
        expect(ADMIN.current!.opsRows).toEqual([]);
        expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
        expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
        expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
        expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
        expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
        prepareBound();
        expect((await callRoute()).status).toBe(200);
        expect(ADMIN.current!.updateCalls).toHaveLength(1);
        expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
      });
    }
    if (type === "payment_intent.succeeded") {
      it.each(["unrelated error", "same message", "same message and name"])("genuine %s still records and dispatches one critical alert", async (kind) => {
        const error = new Error(kind === "unrelated error" ? "synthetic payment command failed"
          : "stripe_webhook_payment_original_binding_pending");
        if (kind === "same message and name") error.name = "PaymentOriginalBindingPendingError";
        prepareBound({ rpcFailure: error });
        expect((await callRoute()).status).toBe(500);
        expect(ADMIN.current!.updateCalls).toEqual([]);
        expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
        expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
        expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          severity: "critical", event: "stripe_webhook_processing_failed",
        }));
        expect(ADMIN.current!.opsRows).toHaveLength(1);
        expect(ADMIN.current!.opsRows[0]).toMatchObject({ severity: "critical", event: "stripe_webhook_processing_failed" });
        expect(NOTIFY_CRITICAL_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_processing_failed" }));
        expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
      });
    }
    it("allows a separately bound second studio/account without borrowing the first", async () => {
      prepareBound({ account: "acct_test_2", studio: "studio-2" });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toHaveLength(1);
      expect(ADMIN.current!.updateCalls).toHaveLength(type === "payment_intent.succeeded" ? 0 : 1);
      expect(ADMIN.current!.eqCalls).toEqual(expect.arrayContaining([
        { table: "payment_charge_attempts", column: "studio_id", value: "studio-2" },
        { table: "payment_charge_attempts", column: "stripe_account_id", value: "acct_test_2" },
      ]));
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    });
    it("does not trust contradictory canonical and legacy metadata IDs", async () => {
      prepareBound({ metadata: { hone_payment_charge_attempt_id: "attempt-1", hone_session_payment_charge_attempt_id: "attempt-other" } });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    });
    it("does not bind a different provider object because metadata names this attempt", async () => {
      prepareBound({ object: { id: type === "charge.refunded" ? "ch_other" : "pi_other" } });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    });
    it("does not borrow a payment row when its account has no studio binding", async () => {
      prepareBound();
      ADMIN.current = makeAdmin({ studio_payment_settings: [{ data: null, error: null }] }, { claim_stripe_event: CLAIM_OK });
      expect((await callRoute()).status).toBe(200);
      expect(writes()).toEqual([]); expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(ADMIN.current!.eqCalls.filter(({ table }) => table === "payment_charge_attempts")).toEqual([]);
    });
  },
);


describe("production failed-attempt status boundary", () => {
  function prepare(status: unknown, error: unknown = { type: "card_error", code: "card_declined" }, original: string | null = "pi_1", row: Record<string, unknown> = {}) {
    CONSTRUCT_EVENT.mockReturnValue({ id: "evt_failed_status", created: 1770000000, type: "payment_intent.payment_failed", account: "acct_test_1", livemode: false,
      data: { object: { id: "pi_1", status, amount: 5000, currency: "cad", customer: "cus_1", last_payment_error: error,
        metadata: { hone_payment_charge_attempt_id: "attempt-1", hone_studio_id: "studio-1", hone_client_id: "client-1", hone_charge_reason: "session_payment" } } } });
    ADMIN.current = makeAdmin({ studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: { id: "attempt-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
        status: "pending_stripe", stripe_livemode: false, stripe_account_id: "acct_test_1", stripe_customer_id: "cus_1", stripe_payment_intent_id: original, stripe_charge_id: null, amount_cents: 5000, currency: "cad", ...row }, error: null }] },
      { claim_stripe_event: CLAIM_OK });
  }
  it("ordinary verified card decline remains failed without a false critical/manual alert", async () => {
    prepare("requires_payment_method");
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.updateCalls).toEqual([expect.objectContaining({ table: "payment_charge_attempts", payload: expect.objectContaining({ status: "failed" }) })]);
    expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
  });
  it.each(["requires_action", "processing", undefined])("active/unknown original (%s) stays unresolved", async (status) => {
    prepare(status);
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "session_payment_needs_manual_review", severity: "critical" }));
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
  });
  it.each([null, "pi_other"])("unbound/wrong original (%s) cannot be retired by a matching decline", async (original) => {
    prepare("requires_payment_method", { type: "card_error", code: "card_declined" }, original);
    expect((await callRoute()).status).toBe(original === null ? 500 : 200);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    if (original === null) {
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
      expect(ADMIN.current!.rpcCalls).toContainEqual({ name: "release_stripe_event_claim_with_error", args: {
        p_event_id: "evt_failed_status", p_claim_token: "claim-token-1", p_error: "stripe_webhook_payment_original_binding_pending",
      } });
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    } else {
      expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
    }
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
  });
  it("requires_payment_method without observed card failure stays manual", async () => {
    prepare("requires_payment_method", null);
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "session_payment_needs_manual_review" }));
  });
  it("verified canceled original remains a terminal control", async () => {
    prepare("canceled", null);
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.updateCalls).toHaveLength(1);
    expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
  });
  it("repeated pending delivery releases only its winning claim, then the same bound event reconciles", async () => {
    let envelope: unknown;
    for (let delivery = 0; delivery < 2; delivery++) {
      prepare("requires_payment_method", { type: "card_error" }, null);
      const signed = CONSTRUCT_EVENT.getMockImplementation()!();
      if (delivery === 0) envelope = signed;
      else expect(signed).toEqual(envelope);
      expect((await callRoute()).status).toBe(500);
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
      expect(ADMIN.current!.rpcCalls.filter(({ name }) => name === "release_stripe_event_claim_with_error")).toHaveLength(1);
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
    }
    prepare("requires_payment_method", { type: "card_error" });
    expect(CONSTRUCT_EVENT.getMockImplementation()!()).toEqual(envelope);
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.updateCalls).toHaveLength(1);
    expect(names(ADMIN.current!.rpcCalls)).toContain("reconcile_bound_payment_event");
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
    expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
    expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
  });
  it.each([
    { stripe_account_id: "acct_other" }, { studio_id: "studio-other" },
    { stripe_customer_id: "cus_other" }, { stripe_customer_id: null },
    { stripe_livemode: true }, { stripe_charge_id: "ch_other" },
  ])("missing PI never suppresses a known contradiction %j", async (row) => {
    prepare("requires_payment_method", { type: "card_error" }, null, row);
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ severity: "critical" }));
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
  });
  it.each(["ready", "failed", "cancelled", "blocked", "succeeded"])("missing original on %s is not a pending binding race", async (status) => {
    prepare("requires_payment_method", { type: "card_error" }, null, { status });
    expect((await callRoute()).status).toBe(200);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
  });
  it("contradictory metadata remains critical even when the original is missing", async () => {
    prepare("requires_payment_method", { type: "card_error" }, null);
    const signed = CONSTRUCT_EVENT.getMockImplementation()!();
    signed.data.object.metadata.hone_session_payment_charge_attempt_id = "attempt-other";
    expect((await callRoute()).status).toBe(200);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledWith(expect.objectContaining({ event: "stripe_webhook_payment_identity_mismatch" }));
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
  });
  it.each(["unrelated", "same message", "same message and name"])("ordinary %s Error still alerts and releases the winning claim", async (kind) => {
    prepare("requires_payment_method");
    const error = new Error(kind === "unrelated" ? "synthetic failed command" : "stripe_webhook_payment_original_binding_pending");
    if (kind === "same message and name") error.name = "PaymentOriginalBindingPendingError";
    const rpc = ADMIN.current!.admin.rpc;
    ADMIN.current!.admin.rpc = async (name, args) => {
      if (name === "reconcile_bound_payment_event") throw error;
      return rpc(name, args);
    };
    expect((await callRoute()).status).toBe(500);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_processing_failed", severity: "critical" }));
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
  });
  // The cleanup of a declined session payment retries through Stripe's redelivery. That is an EXPECTED retry (the cleanup
  // itself raises one warning per retry and one critical alert when it gives up), so the route must not also raise a
  // critical processing alert on every redelivery. It recognizes the exact class, never the message or name.
  it("the dedicated cleanup-retry class releases the claim and answers 500 with NO processing alert", async () => {
    prepare("requires_payment_method");
    const { PaymentDeclineCleanupRetryError } = await import("@/lib/billing/payment-webhook-reconciliation");
    const rpc = ADMIN.current!.admin.rpc;
    ADMIN.current!.admin.rpc = async (name, args) => {
      if (name === "reconcile_bound_payment_event") throw new PaymentDeclineCleanupRetryError();
      return rpc(name, args);
    };
    expect((await callRoute()).status).toBe(500);
    expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
    expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
  });
  it.each(["same message", "same message and name"])("a plain Error with the cleanup-retry %s is still a critical processing failure", async (kind) => {
    prepare("requires_payment_method");
    const error = new Error("payment_intent_failed_cleanup_retry");
    if (kind === "same message and name") error.name = "PaymentDeclineCleanupRetryError";
    const rpc = ADMIN.current!.admin.rpc;
    ADMIN.current!.admin.rpc = async (name, args) => {
      if (name === "reconcile_bound_payment_event") throw error;
      return rpc(name, args);
    };
    expect((await callRoute()).status).toBe(500);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_processing_failed", severity: "critical" }));
  });

});

// Existing metadata refusals must precede classification as an expected binding race.
describe.each(["payment_intent.succeeded", "payment_intent.payment_failed", "charge.refunded"] as const)(
  "pending binding metadata order (future owner): %s", (type) => {
    function prepareMetadata(metadata: Record<string, string>, original: string | null = null) {
      const row = { id: "attempt-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
        status: "pending_stripe", stripe_livemode: false, stripe_account_id: "acct_test_1", stripe_customer_id: "cus_1",
        stripe_payment_intent_id: original, stripe_charge_id: "ch_1", amount_cents: 5000, currency: "cad" };
      const identity = { customer: "cus_1", amount: 5000, currency: "cad", metadata: { hone_payment_charge_attempt_id: "attempt-1", ...metadata } };
      const object = type === "charge.refunded"
        ? { ...identity, id: "ch_1", payment_intent: "pi_1", refunded: true, amount_refunded: 5000, refunds: { data: [{ id: "re_1" }] } }
        : { ...identity, id: "pi_1", latest_charge: "ch_1", status: "requires_payment_method", last_payment_error: { type: "card_error", code: "card_declined" } };
      CONSTRUCT_EVENT.mockReturnValue({ id: "evt_metadata_order", created: 1770000000, type, account: "acct_test_1", livemode: false, data: { object } });
      ADMIN.current = makeAdmin({ studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
        payment_charge_attempts: [{ data: row, error: null }] }, { claim_stripe_event: CLAIM_OK });
    }
    const contradictions = [
      ["hone_studio_id", "studio-other", "studio_id"],
      ["hone_client_id", "client-other", "client_id"],
      ["hone_charge_reason", "no_show_fee", "charge_reason"],
    ] as const;
    it.each(contradictions)("missing original does not suppress existing %s refusal", async (key, value, mismatch) => {
      prepareMetadata({ [key]: value });
      expect((await callRoute()).status).toBe(200);
      expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        severity: "critical", event: "stripe_webhook_metadata_mismatch", safeDetails: expect.objectContaining({ mismatch }),
      }));
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
      expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
    });
    it.each(contradictions)("already-bound %s retains its existing critical refusal", async (key, value, mismatch) => {
      prepareMetadata({ [key]: value }, "pi_1");
      expect((await callRoute()).status).toBe(200);
      expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        severity: "critical", event: "stripe_webhook_metadata_mismatch", safeDetails: expect.objectContaining({ mismatch }),
      }));
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
    });
    it.each([
      ["omitted", {}],
      ["empty", { hone_studio_id: "", hone_client_id: "", hone_charge_reason: "" }],
      ["matching", { hone_studio_id: "studio-1", hone_client_id: "client-1", hone_charge_reason: "session_payment" }],
    ] as const)("%s optional metadata still permits typed retry without adoption", async (_kind, metadata) => {
      prepareMetadata(metadata);
      expect((await callRoute()).status).toBe(500);
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
      expect(ADMIN.current!.rpcCalls.filter(({ name }) => name === "release_stripe_event_claim_with_error")).toEqual([
        { name: "release_stripe_event_claim_with_error", args: { p_event_id: "evt_metadata_order", p_claim_token: "claim-token-1",
          p_error: "stripe_webhook_payment_original_binding_pending" } },
      ]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
      expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
    });
  },
);

// Known money contradictions are not an expected original-binding race.
describe.each(["payment_intent.succeeded", "payment_intent.payment_failed", "charge.refunded", "refund.created", "refund.updated", "refund.failed"] as const)("pending binding money order (future owner): %s", (type) => {
  function prepareMoney(objectOverride: Record<string, unknown> = {}, metadataOverride: Record<string, string> = {}) {
    const row = { id: "attempt-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
      status: "pending_stripe", stripe_livemode: false, stripe_account_id: "acct_test_1", stripe_customer_id: "cus_1",
      stripe_payment_intent_id: null, stripe_charge_id: "ch_1", amount_cents: 5000, currency: "cad" };
    const identity = { customer: "cus_1", amount: 5000, currency: "cad", metadata: {
      hone_payment_charge_attempt_id: "attempt-1", hone_studio_id: "studio-1", hone_client_id: "client-1", hone_charge_reason: "session_payment", ...metadataOverride } };
    const object = type.startsWith("refund.")
      ? { ...identity, id: "re_1", object: "refund", payment_intent: "pi_1", charge: "ch_1", status: "succeeded", ...objectOverride }
      : type === "charge.refunded"
        ? { ...identity, id: "ch_1", payment_intent: "pi_1", refunded: true, amount_refunded: 5000, refunds: { data: [{ id: "re_1" }] }, ...objectOverride }
        : { ...identity, id: "pi_1", latest_charge: "ch_1", status: "requires_payment_method", last_payment_error: { type: "card_error", code: "card_declined" }, ...objectOverride };
    CONSTRUCT_EVENT.mockReturnValue({ id: "evt_money_order", created: 1770000000, type, account: "acct_test_1", livemode: false, data: { object } });
    ADMIN.current = makeAdmin({ studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: row, error: null }] }, { claim_stripe_event: CLAIM_OK });
  }
  const noMoneyWrite = () => {
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
    expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
  };
  it.each([
    ["amount mismatch", { amount: 6000 }], ["currency mismatch", { currency: "usd" }],
    ["missing amount", { amount: undefined }], ["missing currency", { currency: undefined }],
  ] as const)("missing original cannot suppress %s critical refusal", async (_kind, override) => {
    prepareMoney(override);
    expect((await callRoute()).status).toBe(200);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      severity: "critical", event: "stripe_webhook_money_mismatch", safeDetails: expect.objectContaining({ target_event: type }),
    }));

    noMoneyWrite();
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
  });
  it("matching money retains the concrete typed retry without duplicate alert/adoption", async () => {
    prepareMoney();
    expect((await callRoute()).status).toBe(500);
    expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();

    noMoneyWrite();
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    expect(ADMIN.current!.rpcCalls.filter(({ name }) => name === "release_stripe_event_claim_with_error")).toEqual([
      { name: "release_stripe_event_claim_with_error", args: { p_event_id: "evt_money_order", p_claim_token: "claim-token-1",
        p_error: "stripe_webhook_payment_original_binding_pending" } },
    ]);
  });
  it("existing metadata refusal wins once when both metadata and money contradict", async () => {
    prepareMoney({ amount: 6000 }, { hone_client_id: "client-other" });
    expect((await callRoute()).status).toBe(200);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_metadata_mismatch", severity: "critical" }));

    noMoneyWrite();
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
  });
});

// Existing metadata refusals must precede classification as an expected binding race.
describe.each(["payment_intent.succeeded", "payment_intent.payment_failed", "charge.refunded"] as const)(
  "pending binding metadata order: %s", (type) => {
    function prepareMetadata(metadata: Record<string, string>, original: string | null = null) {
      const row = { id: "attempt-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
        status: "pending_stripe", stripe_livemode: false, stripe_account_id: "acct_test_1", stripe_customer_id: "cus_1",
        stripe_payment_intent_id: original, stripe_charge_id: "ch_1", amount_cents: 5000, currency: "cad" };
      const identity = { customer: "cus_1", amount: 5000, currency: "cad", metadata: { hone_payment_charge_attempt_id: "attempt-1", ...metadata } };
      const object = type === "charge.refunded"
        ? { ...identity, id: "ch_1", payment_intent: "pi_1", refunded: true, amount_refunded: 5000, refunds: { data: [{ id: "re_1" }] } }
        : { ...identity, id: "pi_1", latest_charge: "ch_1", status: "requires_payment_method", last_payment_error: { type: "card_error", code: "card_declined" } };
      CONSTRUCT_EVENT.mockReturnValue({ id: "evt_metadata_order", created: 1770000000, type, account: "acct_test_1", livemode: false, data: { object } });
      ADMIN.current = makeAdmin({ studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
        payment_charge_attempts: [{ data: row, error: null }] }, { claim_stripe_event: CLAIM_OK });
    }
    const contradictions = [
      ["hone_studio_id", "studio-other", "studio_id"],
      ["hone_client_id", "client-other", "client_id"],
      ["hone_charge_reason", "no_show_fee", "charge_reason"],
    ] as const;
    it.each(contradictions)("missing original does not suppress existing %s refusal", async (key, value, mismatch) => {
      prepareMetadata({ [key]: value });
      expect((await callRoute()).status).toBe(200);
      expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        severity: "critical", event: "stripe_webhook_metadata_mismatch", safeDetails: expect.objectContaining({ mismatch }),
      }));
      expect(ADMIN.current!.opsRows).toEqual([expect.objectContaining({ event: "stripe_webhook_metadata_mismatch", severity: "critical" })]);
      expect(NOTIFY_CRITICAL_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_metadata_mismatch" }));
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
      expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
    });
    it.each(contradictions)("already-bound %s retains its existing critical refusal", async (key, value, mismatch) => {
      prepareMetadata({ [key]: value }, "pi_1");
      expect((await callRoute()).status).toBe(200);
      expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        severity: "critical", event: "stripe_webhook_metadata_mismatch", safeDetails: expect.objectContaining({ mismatch }),
      }));
      expect(ADMIN.current!.opsRows).toEqual([expect.objectContaining({ event: "stripe_webhook_metadata_mismatch", severity: "critical" })]);
      expect(NOTIFY_CRITICAL_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_metadata_mismatch" }));
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
    });
    it.each([
      ["omitted", {}],
      ["empty", { hone_studio_id: "", hone_client_id: "", hone_charge_reason: "" }],
      ["matching", { hone_studio_id: "studio-1", hone_client_id: "client-1", hone_charge_reason: "session_payment" }],
    ] as const)("%s optional metadata still permits typed retry without adoption", async (_kind, metadata) => {
      prepareMetadata(metadata);
      expect((await callRoute()).status).toBe(500);
      expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
      expect(ADMIN.current!.opsRows).toEqual([]);
      expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
      expect(ADMIN.current!.updateCalls).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
      expect(ADMIN.current!.rpcCalls.filter(({ name }) => name === "release_stripe_event_claim_with_error")).toEqual([
        { name: "release_stripe_event_claim_with_error", args: { p_event_id: "evt_metadata_order", p_claim_token: "claim-token-1",
          p_error: "stripe_webhook_payment_original_binding_pending" } },
      ]);
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
      expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
    });
  },
);

// Known money contradictions are not an expected original-binding race.
describe.each(["payment_intent.succeeded", "payment_intent.payment_failed", "charge.refunded"] as const)("pending binding money order: %s", (type) => {
  function prepareMoney(objectOverride: Record<string, unknown> = {}, metadataOverride: Record<string, string> = {}) {
    const row = { id: "attempt-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
      status: "pending_stripe", stripe_livemode: false, stripe_account_id: "acct_test_1", stripe_customer_id: "cus_1",
      stripe_payment_intent_id: null, stripe_charge_id: "ch_1", amount_cents: 5000, currency: "cad" };
    const identity = { customer: "cus_1", amount: 5000, currency: "cad", metadata: {
      hone_payment_charge_attempt_id: "attempt-1", hone_studio_id: "studio-1", hone_client_id: "client-1", hone_charge_reason: "session_payment", ...metadataOverride } };
    const object = type.startsWith("refund.")
      ? { ...identity, id: "re_1", object: "refund", payment_intent: "pi_1", charge: "ch_1", status: "succeeded", ...objectOverride }
      : type === "charge.refunded"
        ? { ...identity, id: "ch_1", payment_intent: "pi_1", refunded: true, amount_refunded: 5000, refunds: { data: [{ id: "re_1" }] }, ...objectOverride }
        : { ...identity, id: "pi_1", latest_charge: "ch_1", status: "requires_payment_method", last_payment_error: { type: "card_error", code: "card_declined" }, ...objectOverride };
    CONSTRUCT_EVENT.mockReturnValue({ id: "evt_money_order", created: 1770000000, type, account: "acct_test_1", livemode: false, data: { object } });
    ADMIN.current = makeAdmin({ studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: row, error: null }] }, { claim_stripe_event: CLAIM_OK });
  }
  const noMoneyWrite = () => {
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_bound_payment_event");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("reconcile_card_payment_succeeded");
    expect(ACCOUNTS_RETRIEVE).not.toHaveBeenCalled();
  };
  it.each([
    ["amount mismatch", { amount: 6000 }], ["currency mismatch", { currency: "usd" }],
    ["missing amount", { amount: undefined }], ["missing currency", { currency: undefined }],
  ] as const)("missing original cannot suppress %s critical refusal", async (_kind, override) => {
    prepareMoney(override);
    expect((await callRoute()).status).toBe(200);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      severity: "critical", event: "stripe_webhook_money_mismatch", safeDetails: expect.objectContaining({ target_event: type }),
    }));
    expect(ADMIN.current!.opsRows).toEqual([expect.objectContaining({ event: "stripe_webhook_money_mismatch", severity: "critical" })]);
    expect(NOTIFY_CRITICAL_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_money_mismatch" }));
    noMoneyWrite();
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
  });
  it("matching money retains the concrete typed retry without duplicate alert/adoption", async () => {
    prepareMoney();
    expect((await callRoute()).status).toBe(500);
    expect(RECORD_OPS_ALERT).not.toHaveBeenCalled();
    expect(ADMIN.current!.opsRows).toEqual([]);
    expect(NOTIFY_CRITICAL_OPS_ALERT).not.toHaveBeenCalled();
    noMoneyWrite();
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    expect(ADMIN.current!.rpcCalls.filter(({ name }) => name === "release_stripe_event_claim_with_error")).toEqual([
      { name: "release_stripe_event_claim_with_error", args: { p_event_id: "evt_money_order", p_claim_token: "claim-token-1",
        p_error: "stripe_webhook_payment_original_binding_pending" } },
    ]);
  });
  it("existing metadata refusal wins once when both metadata and money contradict", async () => {
    prepareMoney({ amount: 6000 }, { hone_client_id: "client-other" });
    expect((await callRoute()).status).toBe(200);
    expect(RECORD_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_metadata_mismatch", severity: "critical" }));
    expect(ADMIN.current!.opsRows).toEqual([expect.objectContaining({ event: "stripe_webhook_metadata_mismatch", severity: "critical" })]);
    expect(NOTIFY_CRITICAL_OPS_ALERT).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "stripe_webhook_metadata_mismatch" }));
    noMoneyWrite();
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
  });
});

// #1035 Codex P1 4352197747 (P1-B), the webhook half. account.updated and
// capability.updated hold an authoritative Account for a bound account, and
// must record its country through record_stripe_account_jurisdiction, or
// studio_payment_settings.stripe_account_country stays NULL forever.
describe("P1-B: the account arm records the Account's country", () => {
  const US_ACCOUNT = { ...ACCOUNT_OBJECT, country: "US", default_currency: "usd" };
  const RECORDED = {
    data: [{ out_result: "recorded", out_account_country: "US", out_payment_country: "US", out_matches: true }],
    error: null,
  };
  const bound = () => ({
    studio_payment_settings: [
      { data: { studio_id: "studio-1" }, error: null },
      { data: { stripe_onboarding_completed_at: "2026-01-01T00:00:00Z" }, error: null },
    ],
  });
  const record = () => ADMIN.current!.rpcCalls.find((c) => c.name === "record_stripe_account_jurisdiction");

  it("account.updated records country and default currency after the status sync", async () => {
    CONSTRUCT_EVENT.mockReturnValue({ ...accountEvent(), data: { object: US_ACCOUNT } });
    ADMIN.current = makeAdmin(bound(), { claim_stripe_event: CLAIM_OK, record_stripe_account_jurisdiction: RECORDED });
    expect((await callRoute()).status).toBe(200);
    const order = names(ADMIN.current.rpcCalls);
    expect(order.indexOf("record_stripe_account_jurisdiction")).toBeGreaterThan(order.indexOf("sync_studio_account_status"));
    expect(record()?.args).toEqual({
      p_studio_id: "studio-1",
      p_stripe_account_id: "acct_test_1",
      p_stripe_livemode: false,
      p_country: "US",
      p_default_currency: "usd",
    });
    expect(order).toContain("mark_stripe_event_processed");
  });

  it("capability.updated records the identity-verified retrieved Account", async () => {
    CONSTRUCT_EVENT.mockReturnValue({ ...accountEvent("capability.updated"), data: { object: { id: "card_payments", account: "acct_test_1" } } });
    ACCOUNTS_RETRIEVE.mockResolvedValue(US_ACCOUNT);
    ADMIN.current = makeAdmin(bound(), { claim_stripe_event: CLAIM_OK, record_stripe_account_jurisdiction: RECORDED });
    expect((await callRoute()).status).toBe(200);
    expect(record()?.args).toMatchObject({ p_stripe_account_id: "acct_test_1", p_country: "US" });
  });

  it("an rpc error fails the event retryably and never marks it processed", async () => {
    CONSTRUCT_EVENT.mockReturnValue({ ...accountEvent(), data: { object: US_ACCOUNT } });
    ADMIN.current = makeAdmin(bound(), {
      claim_stripe_event: CLAIM_OK,
      record_stripe_account_jurisdiction: { data: null, error: { code: "XX000", message: "boom" } },
    });
    expect((await callRoute()).status).toBe(500);
    expect(names(ADMIN.current.rpcCalls)).not.toContain("mark_stripe_event_processed");
  });

  it("an account.updated object for ANOTHER account is never recorded against this binding", async () => {
    CONSTRUCT_EVENT.mockReturnValue({ ...accountEvent(), data: { object: { ...US_ACCOUNT, id: "acct_other" } } });
    ADMIN.current = makeAdmin(bound(), { claim_stripe_event: CLAIM_OK, record_stripe_account_jurisdiction: RECORDED });
    await callRoute();
    expect(record()).toBeUndefined();
  });

  // #1035 Codex P2 4352568927. No observation was stored for these, so
  // acknowledging the event would drop the only delivery that could record it.
  it.each([
    ["not_bound", { data: [{ out_result: "not_bound", out_account_country: null, out_payment_country: "US", out_matches: null }], error: null }],
    ["invalid_input", { data: [{ out_result: "invalid_input", out_account_country: null, out_payment_country: null, out_matches: null }], error: null }],
    ["an empty result set", { data: [], error: null }],
    ["a null result", { data: null, error: null }],
    ["a malformed row", { data: [{ out_result: 7 }], error: null }],
    ["an unknown result", { data: [{ out_result: "mystery", out_matches: true }], error: null }],
  ])("P2: %s stored nothing, so the event fails retryably and is never marked processed", async (_label, reply) => {
    CONSTRUCT_EVENT.mockReturnValue({ ...accountEvent(), data: { object: US_ACCOUNT } });
    ADMIN.current = makeAdmin(bound(), { claim_stripe_event: CLAIM_OK, record_stripe_account_jurisdiction: reply });
    expect((await callRoute()).status).toBe(500);
    expect(names(ADMIN.current.rpcCalls)).toContain("record_stripe_account_jurisdiction");
    expect(names(ADMIN.current.rpcCalls)).not.toContain("mark_stripe_event_processed");
  });

  it("a persisted country_conflict is acknowledged: it is a recorded fact, not a retryable failure", async () => {
    CONSTRUCT_EVENT.mockReturnValue({ ...accountEvent(), data: { object: US_ACCOUNT } });
    ADMIN.current = makeAdmin(bound(), {
      claim_stripe_event: CLAIM_OK,
      record_stripe_account_jurisdiction: {
        data: [{ out_result: "country_conflict", out_account_country: "CA", out_payment_country: "US", out_matches: false }],
        error: null,
      },
    });
    expect((await callRoute()).status).toBe(200);
    expect(names(ADMIN.current.rpcCalls)).toContain("mark_stripe_event_processed");
  });
});

// ===========================================================================
// W-O1: a governed-path refund REFUSAL is never both unrecorded and final.
// Ports #1081's durable behaviour (review M1) onto 0240's governed path: the
// refusal answers 200 only when its critical ops_alerts row was written; if the
// insert fails, the route releases the claim, answers 500 and Stripe redelivers.
// The REAL alert writer runs; only its insert result is scripted, because
// recordOpsAlert never throws and a mocked throw would prove nothing.
// ===========================================================================
describe("W-O1 governed refund refusal through the route, real alert writer", () => {
  function prepareCharge(refunds: unknown, refundStatus: string | null = "pending_stripe", rowOverride: Record<string, unknown> = {}, rpcExtra: Record<string, ReadResult | ((args: Record<string, unknown>) => ReadResult)> = {}) {
    const row = {
      id: "attempt-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
      status: "succeeded", stripe_livemode: false, stripe_account_id: "acct_test_1",
      stripe_customer_id: "cus_1", stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1",
      amount_cents: 5000, currency: "cad", charged_at: null, refund_status: refundStatus,
      refund_amount_cents: refundStatus ? 5000 : null, refunded_at: null, stripe_refund_id: null, ...rowOverride,
    };
    const object = {
      object: "charge", id: "ch_1", status: "succeeded", paid: true, captured: true, livemode: false,
      payment_intent: "pi_1", customer: "cus_1", amount: 5000, amount_captured: 5000, currency: "cad",
      refunded: true, amount_refunded: 5000, metadata: { hone_payment_charge_attempt_id: "attempt-1" },
      ...(refunds === undefined ? {} : { refunds }),
    };
    CONSTRUCT_EVENT.mockReturnValue({ id: "evt_refund_refused", created: 1770000000, type: "charge.refunded",
      account: "acct_test_1", livemode: false, data: { object } });
    ADMIN.current = makeAdmin({
      studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: row, error: null }],
    }, { claim_stripe_event: CLAIM_OK, ...rpcExtra });
  }
  const oneRefund = (status: string) => ({ object: "list", has_more: false, data: [{ object: "refund", id: "re_1",
    amount: 5000, currency: "cad", charge: "ch_1", payment_intent: "pi_1", status }] });
  const completionWrites = () =>
    ADMIN.current!.updateCalls.filter((u) => u.payload.refund_status === "succeeded");
  const failInsert = () => { OPS_INSERT_ERROR.current = { code: "XX000", message: "synthetic ops_alerts insert failure" }; };
  const refusals = [
    ["the default payload with no refund object (refused before the command)", undefined, "charge_refunded_cumulative_evidence_refused"],
    ["a pending refund (refused by the bound command)", oneRefund("pending"), "stripe_webhook_bound_command_refused"],
  ] as const;

  it.each(refusals)("alert row written for %s: the refusal is final (200), nothing completed", async (_l, refunds, alert) => {
    prepareCharge(refunds);
    expect((await callRoute()).status).toBe(200);
    expect(completionWrites()).toEqual([]);
    expect(ADMIN.current!.opsRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: alert, severity: "critical" }),
    ]));
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
  });

  it.each(refusals)("alert insert FAILS for %s: the route answers 500, releases the claim, completes nothing", async (_l, refunds) => {
    prepareCharge(refunds);
    failInsert();
    expect((await callRoute()).status).toBe(500);
    expect(completionWrites()).toEqual([]);
    expect(ADMIN.current!.opsRows).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
  });

  // A current Stripe API version omits the charge's refund list. When the row has ALREADY recorded the full refund (succeeded, the
  // whole amount, a refund id) and Stripe's charge totals agree, the event is a no-op: no alert, no write, processed. Every other
  // shape below still takes the fail-closed refusal and its critical alert.
  const recorded = { refunded_at: "2026-12-02T21:38:11Z", stripe_refund_id: "re_1" };
  it("omitted refund list + row already records the full refund: no alert, nothing written, processed", async () => {
    prepareCharge(undefined, "succeeded", recorded);
    expect((await callRoute()).status).toBe(200);
    expect(completionWrites()).toEqual([]);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(ADMIN.current!.opsRows).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
  });
  it.each([
    ["the row has no Stripe refund id", undefined, { stripe_refund_id: null }],
    ["the row recorded only part of the payment", undefined, { stripe_refund_id: "re_1", refund_amount_cents: 2000 }],
    ["the row recorded a different currency", undefined, { stripe_refund_id: "re_1", currency: "usd" }],
    ["the event carries an INCOMPLETE list (has_more)", { object: "list", has_more: true, data: [] }, recorded],
  ] as const)("still refused with the critical alert when %s", async (_l, refunds, override) => {
    prepareCharge(refunds, "succeeded", override);
    expect((await callRoute()).status).toBe(200);
    expect(completionWrites()).toEqual([]);
    expect(ADMIN.current!.opsRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: "critical" }),
    ]));
  });

  // A SPLIT-PAYMENT (billed) visit's full refund whose event OMITS the refund list (current Stripe API versions): Hone reads the complete list from
  // Stripe on the event's account and places each refund under the visit lock, so no false billed_refund_list_incomplete alert is raised.
  describe("billed full refund with the refund list omitted by Stripe", () => {
    // Like the real command on a billed payment: the write-free probe (no refund) answers "billed"; a refund is placed ("flagged").
    const billed = { flag_payment_refund_review: (a: Record<string, unknown>) => ({ data: [{ result: a.p_stripe_refund_id == null ? "billed" : "flagged" }], error: null }) };
    const fetched = (has_more = false) => ({ object: "list", has_more, data: [{ object: "refund", id: "re_dash", amount: 5000, currency: "cad",
      charge: "ch_1", payment_intent: "pi_1", status: "succeeded", metadata: {} }] });
    const flagCalls = () => ADMIN.current!.rpcCalls.filter((c) => c.name === "flag_payment_refund_review").map((c) => c.args.p_reason_code);
    beforeEach(() => { REFUNDS_LIST.mockReset(); });

    it("charge-level event FIRST: the list is read from Stripe, the refund placed, no alert, processed", async () => {
      REFUNDS_LIST.mockResolvedValue(fetched());
      prepareCharge(undefined, null, {}, billed);
      expect((await callRoute()).status).toBe(200);
      expect(REFUNDS_LIST).toHaveBeenCalledWith(expect.objectContaining({ charge: "ch_1" }), { stripeAccount: "acct_test_1" });
      expect(flagCalls()).toEqual(["list_incomplete", "partial_dashboard_refund"]); // the write-free billed probe, then the one refund
      expect(ADMIN.current!.opsRows).toEqual([]);
      expect(completionWrites()).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
    });

    it("DUPLICATE delivery of the same event: placed again (the database answers it idempotently), still no alert", async () => {
      REFUNDS_LIST.mockResolvedValue(fetched());
      const placed: unknown[] = [];
      for (let delivery = 0; delivery < 2; delivery += 1) { // Stripe redelivers the same event; each delivery reads the payment row afresh
        prepareCharge(undefined, null, {}, billed);
        expect((await callRoute()).status).toBe(200);
        placed.push(...ADMIN.current!.rpcCalls.filter((c) => c.name === "flag_payment_refund_review" && c.args.p_stripe_refund_id === "re_dash").map((c) => c.args.p_event_id));
        expect(ADMIN.current!.opsRows).toEqual([]);
      }
      expect(placed).toEqual(["evt_refund_refused", "evt_refund_refused"]); // the same refund, under the same event id: the database's idempotent decision
    });

    it("GENUINELY incomplete evidence (Stripe's own list has more): the operator-only billed alert, nothing placed", async () => {
      REFUNDS_LIST.mockResolvedValue(fetched(true));
      prepareCharge(undefined, null, {}, billed);
      expect((await callRoute()).status).toBe(200);
      expect(flagCalls()).toEqual(["list_incomplete", "list_incomplete"]);
      expect(ADMIN.current!.opsRows).toEqual([expect.objectContaining({ event: "billed_refund_list_incomplete", severity: "critical", studio_id: null, client_id: null })]);
    });

    it("an event that CARRIES an incomplete list never fetches and still alerts", async () => {
      prepareCharge({ object: "list", has_more: true, data: [] }, null, {}, billed);
      expect((await callRoute()).status).toBe(200);
      expect(REFUNDS_LIST).not.toHaveBeenCalled();
      expect(ADMIN.current!.opsRows).toEqual([expect.objectContaining({ event: "billed_refund_list_incomplete" })]);
    });

    it("a failed Stripe read answers 500 and releases the claim, so Stripe redelivers; no alert, nothing placed", async () => {
      REFUNDS_LIST.mockRejectedValue(new Error("network"));
      prepareCharge(undefined, null, {}, billed);
      expect((await callRoute()).status).toBe(500);
      expect(flagCalls()).toEqual(["list_incomplete"]);
      expect(ADMIN.current!.opsRows.filter((r) => String(r.event).startsWith("billed_refund_"))).toEqual([]);
      expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    });
  });

  // Insurance F1: only refund_evidence_refused goes to the flag call as the evidence reason. The other three refusals keep their durable alert (legacy: studio alert as before;
  // billed: operator-only alert with no studio, client or visit), and nothing is flagged or placed.
  describe.each(["identity_mismatch", "invalid_input", "terminal_refund_mismatch"])("a standalone refund refused by the bound command with %s", (code) => {
    const prepareRefused = (flag: "not_billed" | "billed") => {
      CONSTRUCT_EVENT.mockReturnValue({ id: "evt_refund_refused_" + code, created: 1770000000, type: "refund.updated",
        account: "acct_test_1", livemode: false, data: { object: { id: "re_1", charge: "ch_1", payment_intent: "pi_1",
          amount: 5000, currency: "cad", status: "succeeded", metadata: { hone_payment_charge_attempt_id: "attempt-1" } } } });
      ADMIN.current = makeAdmin({
        studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
        payment_charge_attempts: [{ data: { id: "attempt-1", studio_id: "studio-1", client_id: "client-1",
          charge_reason: "session_payment", status: "succeeded", stripe_livemode: false, stripe_account_id: "acct_test_1",
          stripe_customer_id: "cus_1", stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1", amount_cents: 5000,
          currency: "cad", refund_status: "pending_stripe", stripe_refund_id: "re_1" }, error: null }],
      }, { claim_stripe_event: CLAIM_OK, reconcile_bound_payment_event: { data: [{ result: code }], error: null },
           flag_payment_refund_review: { data: [{ result: flag }], error: null } });
    };
    it("a legacy visit keeps the studio alert, and the flag call only learned 'not billed'", async () => {
      prepareRefused("not_billed");
      expect((await callRoute()).status).toBe(200);
      expect(ADMIN.current!.opsRows).toEqual([expect.objectContaining({ event: "stripe_webhook_bound_command_refused", severity: "critical" })]);
      // The legacy alert is the SAME alert the writer always produced for this event (the webhook passes the studio); whether the stored row is studio-attributed or operator-only is
      // the writer's own rule (HON-125, routeOperatorOnly), so this test does not pin the row's studio_id.
      const flags = ADMIN.current!.rpcCalls.filter((c) => c.name === "flag_payment_refund_review");
      expect(flags.map((c) => c.args.p_reason_code)).toEqual(["refund_evidence_refused"]);
      expect(flags[0].args.p_stripe_refund_id ?? null).toBeNull();
    });
    it("a billed payment keeps a DURABLE operator alert with no studio and no client, and the claim is released when it cannot be kept", async () => {
      prepareRefused("billed");
      expect((await callRoute()).status).toBe(200);
      const rows = ADMIN.current!.opsRows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ event: "billed_refund_unplaceable", severity: "critical" });
      expect(rows[0].studio_id ?? rows[0].studioId ?? null).toBeNull();
      expect(JSON.stringify(rows[0])).not.toMatch(/client-1|studio-1/);
      prepareRefused("billed");
      failInsert();
      expect((await callRoute()).status).toBe(500);
      expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
      expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    });
  });

  it("alert insert FAILS for a refused standalone refund.updated: 500 and the claim is released", async () => {
    CONSTRUCT_EVENT.mockReturnValue({ id: "evt_refund_status_refused", created: 1770000000, type: "refund.updated",
      account: "acct_test_1", livemode: false, data: { object: { id: "re_1", charge: "ch_1", payment_intent: "pi_1",
        amount: 5000, currency: "cad", status: "succeeded", metadata: { hone_payment_charge_attempt_id: "attempt-1" } } } });
    ADMIN.current = makeAdmin({
      studio_payment_settings: [{ data: { studio_id: "studio-1" }, error: null }],
      payment_charge_attempts: [{ data: { id: "attempt-1", studio_id: "studio-1", client_id: "client-1",
        charge_reason: "session_payment", status: "succeeded", stripe_livemode: false, stripe_account_id: "acct_test_1",
        stripe_customer_id: "cus_1", stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1", amount_cents: 5000,
        currency: "cad", refund_status: "pending_stripe", stripe_refund_id: "re_1" }, error: null }],
    }, { claim_stripe_event: CLAIM_OK, reconcile_bound_payment_event: { data: [{ result: "refund_evidence_refused" }], error: null } });
    failInsert();
    expect((await callRoute()).status).toBe(500);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).toContain("release_stripe_event_claim_with_error");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
  });

  // Anti-vacuity: the same failing sink does not block a CONFIRMED refund, so
  // the 500s above come from the refusal, not from the sink alone.
  it("control: with the same failing alert insert, a confirmed refund still completes (200)", async () => {
    prepareCharge(oneRefund("succeeded"));
    failInsert();
    expect((await callRoute()).status).toBe(200);
    expect(completionWrites()).toHaveLength(1);
    expect(names(ADMIN.current!.rpcCalls)).toContain("mark_stripe_event_processed");
  });

  // W-O2 is NOT in this change (Codex P2 4368957763 scope is W-O1 only). At this
  // head an already-refunded row with the default payload still reaches the
  // cumulative refusal, so with a failing sink it is retryable like any other
  // refusal: never final without its alert, and it writes nothing.
  it("already-refunded row, default payload, failing sink: retryable (500), nothing written", async () => {
    prepareCharge(undefined, "succeeded");
    failInsert();
    expect((await callRoute()).status).toBe(500);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
  });

  // Codex P2 4368957763, end to end across deliveries of ONE event id:
  // (1) the alert insert fails -> 500, claim released with an error, not processed;
  // (2) Stripe's redelivery with a healthy sink -> the alert persists, the event
  //     is marked processed exactly once, 200;
  // (3) a further duplicate after that success -> the claim reports
  //     already_processed: no handler, no second alert, no second mark.
  it.each(refusals)("redelivery sequence for %s: fail -> retry succeeds once -> duplicate is a no-op", async (_l, refunds, alert) => {
    prepareCharge(refunds);
    failInsert();
    const first = await callRoute();
    expect(first.status).toBe(500);
    const release = ADMIN.current!.rpcCalls.find((c) => c.name === "release_stripe_event_claim_with_error");
    expect(release?.args).toMatchObject({ p_event_id: "evt_refund_refused", p_error: "stripe_webhook_refund_refusal_unrecorded" });
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("mark_stripe_event_processed");
    expect(ADMIN.current!.opsRows).toEqual([]);

    prepareCharge(refunds);
    OPS_INSERT_ERROR.current = null;
    const second = await callRoute();
    expect(second.status).toBe(200);
    expect(ADMIN.current!.opsRows.filter((r) => r.event === alert)).toHaveLength(1);
    const marks = ADMIN.current!.rpcCalls.filter((c) => c.name === "mark_stripe_event_processed");
    expect(marks).toHaveLength(1);
    expect(marks[0].args.p_event_id).toBe("evt_refund_refused");
    expect(names(ADMIN.current!.rpcCalls)).not.toContain("release_stripe_event_claim_with_error");
    expect(completionWrites()).toEqual([]);

    prepareCharge(refunds);
    ADMIN.current = makeAdmin({}, { claim_stripe_event: { data: [{ already_processed: true,
      currently_processing_elsewhere: false, claimed_by_this_request: false, claim_token: null }], error: null } });
    const third = await callRoute();
    expect(third.status).toBe(200);
    expect(await third.json()).toMatchObject({ ok: true, alreadyProcessed: true });
    expect(names(ADMIN.current!.rpcCalls)).toEqual(["claim_stripe_event"]);
    expect(ADMIN.current!.opsRows).toEqual([]);
    expect(ADMIN.current!.updateCalls).toEqual([]);
  });
});

// ===========================================================================
// A SIGNED PARTIAL REFUND IS NOT RECORDED TODAY (HON-49). These pin TODAY'S behaviour, named as such, so that
// the day partial refunds are recorded (HON-49) they fail on purpose and are REWRITTEN with the new rule, never loosened.
// What is pinned: a signed charge.refunded for less than the whole charge raises a critical alert, changes NO row, is
// acknowledged as processed (200), and leaves the panel and the balance reading "not refunded".
// ===========================================================================
describe("PINNED TODAY (HON-49): a partial refund recorded in Stripe is not recorded in Hone", () => {
  const attemptRow = () => ({
    id: "attempt-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
    status: "succeeded", stripe_livemode: false, stripe_account_id: "acct_test_1",
    stripe_customer_id: "cus_1", stripe_payment_intent_id: "pi_1", stripe_charge_id: "ch_1",
    amount_cents: 5000, currency: "cad", charged_at: null, refund_status: null,
    refund_amount_cents: null, refunded_at: null, stripe_refund_id: null,
  });
  // One fake database for a whole test, with enough queued reads for `deliveries` webhook calls, so everything the route did is
  // visible together (a fresh fake per call would hide the earlier calls).
  function startDatabase(deliveries: number) {
    ADMIN.current = makeAdmin({
      studio_payment_settings: Array.from({ length: deliveries }, () => ({ data: { studio_id: "studio-1" }, error: null })),
      payment_charge_attempts: Array.from({ length: deliveries }, () => ({ data: attemptRow(), error: null })),
    }, { claim_stripe_event: CLAIM_OK });
  }
  function partial(eventId: string, refunds: Array<{ id: string; amount: number }>) {
    const refunded = refunds.reduce((n, r) => n + r.amount, 0);
    const event = {
      id: eventId, object: "event", created: 1770000000, type: "charge.refunded", account: "acct_test_1", livemode: false,
      data: { object: {
        object: "charge", id: "ch_1", status: "succeeded", paid: true, captured: true, livemode: false,
        payment_intent: "pi_1", customer: "cus_1", amount: 5000, amount_captured: 5000, currency: "cad",
        refunded: false, amount_refunded: refunded, metadata: { hone_payment_charge_attempt_id: "attempt-1" },
        refunds: { object: "list", has_more: false, data: refunds.map((r) => ({ object: "refund", id: r.id, amount: r.amount,
          currency: "cad", charge: "ch_1", payment_intent: "pi_1", status: "succeeded" })) },
      } },
    };
    const webhooks = new Stripe("sk_test_synthetic_no_network").webhooks;
    CONSTRUCT_EVENT.mockImplementation((body, header, secret) => webhooks.constructEvent(body, header, secret));
    const payload = JSON.stringify(event);
    return post(payload, webhooks.generateTestHeaderString({ payload, secret: "whsec_test" }));
  }
  const alerts = () => ADMIN.current!.opsRows.filter((r) => r.event === "charge_refunded_partial_out_of_band");
  // The only database commands a partial refund may run: claim the event, ask the billed-payment review flag whether this is a split-payment visit
  // (a READ of the visit's billing state that answers not_billed here and writes nothing), then mark it processed. Any other command (a different
  // one that writes the row, for example) fails the exact-list checks below.
  const ONLY_CLAIM_AND_MARK = ["claim_stripe_event", "flag_payment_refund_review", "mark_stripe_event_processed"];

  it("one signed partial refund (2000 of 5000): critical alert, no row change, only claim and mark commands, acknowledged", async () => {
    startDatabase(1);
    const res = await callRoute(partial("evt_partial_1", [{ id: "re_1", amount: 2000 }]));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(alerts()).toEqual([expect.objectContaining({ severity: "critical" })]);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).toEqual(ONLY_CLAIM_AND_MARK);
  });

  it("a second partial (3000 of 5000 in all) is treated the same: no row change, two critical alerts in all, only claim and mark commands each time", async () => {
    startDatabase(2);
    expect((await callRoute(partial("evt_partial_1", [{ id: "re_1", amount: 2000 }]))).status).toBe(200);
    expect(alerts()).toHaveLength(1);
    const res = await callRoute(partial("evt_partial_2", [{ id: "re_1", amount: 2000 }, { id: "re_2", amount: 1000 }]));
    expect(res.status).toBe(200);
    expect(alerts()).toEqual([
      expect.objectContaining({ severity: "critical", stripe_event_id: "evt_partial_1" }),
      expect.objectContaining({ severity: "critical", stripe_event_id: "evt_partial_2" }),
    ]);
    expect(ADMIN.current!.updateCalls).toEqual([]);
    expect(names(ADMIN.current!.rpcCalls)).toEqual([...ONLY_CLAIM_AND_MARK, ...ONLY_CLAIM_AND_MARK]);
  });

  it("with the row untouched, the panel and the balance both still say the whole charge is refundable and kept", async () => {
    const { refundDisplayState } = await import("@/lib/billing/refund-display-state");
    const { outstandingForAppointment } = await import("@/lib/billing/outstanding-balance");
    const row = attemptRow();
    expect(refundDisplayState({
      chargeStatus: row.status, amountCents: row.amount_cents, refundStatus: row.refund_status,
      refundAmountCents: row.refund_amount_cents, providerRefundStatus: null, stripeRefundId: row.stripe_refund_id,
      cumulativeFullRefundVerified: false,
    })).toEqual({ kind: "not_refunded", remainingRefundableCents: 5000, mayStartRefund: true });
    expect(outstandingForAppointment({
      status: "completed", endsAt: "2026-10-01T15:00:00Z", now: "2026-11-03T12:00:00Z", quoteCents: 5000, studioCurrency: "CAD",
      settlements: [], cards: [{ status: "succeeded", amountCents: 5000, refundStatus: null, refundAmountCents: null, currency: "cad" }],
    })).toEqual({ kind: "paid" });
  });
});
