import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

// HON-90: the real runSessionPaymentCharge with Stripe and the database faked. What is sent and when it is refused. A Canadian studio without the fee: canada-without-fee.test.ts.
type Rec = Record<string, unknown>;
const h = vi.hoisted(() => ({
  livemode: true, rows: {} as Record<string, Record<string, unknown> | null>, missing: [] as string[], calls: [] as string[], creates: [] as Array<{ params: Record<string, unknown>; key: string }>,
  reply: {} as Record<string, unknown>, createError: null as unknown, loseClaimAnswer: false, afterClaim: null as null | (() => void), neverPaid: false, exemption: null as string | null, beforeClaim: null as null | (() => void), storedFeeRead: null as null | (() => Promise<unknown>), alerts: [] as Array<{ severity: string; event: string }>, reads: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => h.livemode }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: () => ({
    on: () => undefined, off: () => undefined,
    paymentIntents: {
      create: async (params: Rec, opts: { idempotencyKey: string }) => {
        h.calls.push("create"); h.creates.push({ params, key: opts.idempotencyKey });
        if (h.createError) throw h.createError;
        return { id: "pi_1", status: "succeeded", amount: params.amount, currency: params.currency, latest_charge: "ch_1", ...h.reply };
      },
      retrieve: async () => { throw new Error("not expected"); },
    },
  }),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { severity: string; event: string }) => { h.alerts.push({ severity: a.severity, event: a.event }); } }));
vi.mock("@/lib/billing/charge-description", () => ({ buildChargeDescription: () => "desc" }));
vi.mock("@/lib/consent/current-card-authorization", () => {
  const signed = async () => ({ kind: "signed_current", signatureId: "sig-1", templateId: "tpl-1", templateVersion: 3, signedAt: "2026-08-01T00:00:00.000Z" });
  return { getChargeReadyCardAuthorizationStatus: signed, getCardAuthorizationStatus: signed };
});
const ids = { STUDIO: "11111111-1111-4111-8111-111111111111", CLIENT: "22222222-2222-4222-8222-222222222222", ATTEMPT: "33333333-3333-4333-8333-333333333333" };
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Rec = {}; let patch: Rec | null = null; let wanted = "";
      const read = () => {
        const absent = h.missing.includes(table) || (h.missing.includes("0597") && (table.includes("platform_fee") || wanted.includes("platform_fee")));
        return absent ? { data: null, error: { code: table === "payment_charge_attempts" ? "42703" : "PGRST205" } } : { data: h.rows[table] ? { ...h.rows[table] } : null, error: null };
      };
      const save = () => {
        if (table === "payment_charge_attempts") Object.assign(h.rows[table] as Rec, patch);
        return { data: [{ id: ids.ATTEMPT }], error: null };
      };
      q.select = (columns: string) => { if (patch) return Promise.resolve(save()); wanted = columns; h.reads.push(table); return q; };
      for (const m of ["eq", "is", "in", "or", "neq", "lt", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => (h.storedFeeRead && wanted === "platform_fee_cents" ? h.storedFeeRead() : read());
      q.single = async () => read();
      q.update = (p: Rec) => { patch = p; return q; };
      q.then = (done: (v: unknown) => unknown) => done(patch ? save() : read());
      return q;
    },
    // The same steps as 0597 and 0477; tests/db/platform-fee-0597.db.test.ts proves the real ones.
    rpc: async (name: string, args: Rec = {}) => {
      const withFee = name === "claim_session_payment_with_platform_fee";
      if (!withFee && name !== "claim_session_payment_charge_attempt") return { data: null, error: null };
      if (withFee && h.missing.includes("0597")) return { data: null, error: { code: "PGRST202" } };
      h.beforeClaim?.(); h.beforeClaim = null;
      const a = h.rows.payment_charge_attempts as Rec; const setting = h.rows.studio_platform_fee_settings; const ready = a.status === "ready";
      const enabled = withFee && args.p_fee_in_use !== false && setting?.enabled === true && a.charge_reason === "session_payment";
      if (withFee && ready && !enabled && !h.exemption && a.stripe_livemode && (a.currency === "usd" || h.neverPaid)) return { data: { result: "platform_fee_not_enabled" }, error: null };
      h.calls.push(withFee ? "claim with fee" : "claim");
      if (ready) {
        a.status = "pending_stripe";
        const cents = enabled ? Math.floor((Number(a.amount_cents) * Number(setting?.fee_bps) + 5000) / 10000) : 0;
        if (cents > 0) a.platform_fee_cents = cents;
        else if (withFee) a.platform_fee_exemption_id = h.exemption;
      }
      h.afterClaim?.();
      if (h.loseClaimAnswer) return { data: null, error: { code: "57014" } };
      const { platform_fee_cents: stored, platform_fee_exemption_id: exemption, ...claimed } = a;
      const answer = { ...claimed, result: ready ? "claimed" : "already_pending", attempt_id: a.id, status_before_claim: ready ? "ready" : "pending_stripe", updated_at: new Date().toISOString() };
      return { data: withFee ? { ...answer, platform_fee_cents: stored ?? null, platform_fee_exemption_id: exemption ?? null } : [answer], error: null };
    },
  }),
}));
const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");
const run = () => runSessionPaymentCharge({ attemptId: ids.ATTEMPT, studioId: ids.STUDIO, practitionerId: "44444444-4444-4444-8444-444444444444" } as never);
const arrange = (country: "US" | "CA", livemode = true) => {
  const card = { stripe_livemode: livemode, stripe_account_id: "acct_test", stripe_customer_id: "cus_test", stripe_payment_method_id: "pm_test", card_authorization_signature_id: "sig-1", client_id: ids.CLIENT, studio_id: ids.STUDIO };
  Object.assign(h, { livemode, missing: [], calls: [], creates: [], reply: {}, createError: null, loseClaimAnswer: false, afterClaim: null, neverPaid: false, exemption: null, beforeClaim: null, storedFeeRead: null, alerts: [], reads: [] });
  h.rows = {
    payment_charge_attempts: {
      ...card, id: ids.ATTEMPT, charge_reason: "session_payment", session_id: "55555555-5555-4555-8555-555555555555", appointment_id: "66666666-6666-4666-8666-666666666666", amount_cents: 10000,
      currency: country === "US" ? "usd" : "cad", status: "ready", client_payment_method_id: "cpm-1", stripe_payment_intent_id: null, stripe_idempotency_key: null, platform_fee_cents: null, updated_at: "2026-12-23T00:00:00.000Z",
    },
    client_payment_methods: { ...card, id: "cpm-1", status: "active" },
    studio_payment_settings: { stripe_account_status: "enabled", stripe_charges_enabled: true, stripe_account_id: "acct_test", stripe_livemode: livemode, stripe_account_country: country },
    studio_payment_jurisdictions: { payment_country: country, payment_currency: country === "US" ? "usd" : "cad" },
    client_stripe_customers: { stripe_customer_id: "cus_test" },
    studio_platform_fee_settings: { enabled: true, fee_bps: 50 },
  };
};
const sent = () => h.creates.map((c) => [c.key, c.params.application_fee_amount ?? null]);
const stored = () => (h.rows.payment_charge_attempts as Rec).platform_fee_cents;
beforeEach(() => { vi.stubEnv("HONE_PLATFORM_FEE", "on"); vi.spyOn(console, "error").mockImplementation(() => undefined); arrange("US"); });
afterEach(() => vi.unstubAllEnvs());

describe("an eligible US treatment payment", () => {
  it("$100.00 sends a fee of $0.50, stored with the claim and before the request; the client pays $100.00", async () => {
    expect(await run()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.calls).toEqual(["claim with fee", "create"]);
    expect(h.creates[0].params).toMatchObject({ amount: 10000, currency: "usd", application_fee_amount: 50 });
    expect(JSON.stringify({ ...h.creates[0].params, application_fee_amount: undefined })).not.toMatch(/fee/i);
  });
  it("an answer lost at Stripe: the repeat sends the same key and the same fee, also after the setting changed", async () => {
    h.createError = new Stripe.errors.StripeConnectionError({ message: "synthetic" } as never);
    expect(await run()).toMatchObject({ outcome: "needs_manual_review" });
    (h.rows.payment_charge_attempts as Rec).status = "pending_stripe";
    h.rows.studio_platform_fee_settings = { enabled: false, fee_bps: 25 };
    h.createError = null;
    await run();
    expect(sent()).toEqual([[h.creates[0].key, 50], [h.creates[0].key, 50]]);
  });
  it("a declined card: failed as before, and the fee is only what was asked for", async () => {
    h.createError = new Stripe.errors.StripeCardError({ message: "synthetic", code: "card_declined", type: "card_error", statusCode: 402 } as never);
    expect(await run()).toMatchObject({ ok: false, outcome: "failed" });
    expect(h.creates).toHaveLength(1);
  });
});

describe.each(["US", "CA"] as const)("the fee sent is always the fee stored (%s)", (country) => {
  beforeEach(() => arrange(country));
  it("the answer of the claim is lost after it was saved: nothing is sent, the person is told so, and the next press sends the stored fee", async () => {
    h.loseClaimAnswer = true;
    expect(await run()).toEqual({ ok: false, outcome: "failed", message: "Nothing was charged. We could not start the payment. Please try again." });
    expect([h.creates, stored()]).toEqual([[], 50]);
    h.loseClaimAnswer = false;
    expect(await run()).toMatchObject({ ok: true });
    expect(sent().map(([, fee]) => fee)).toEqual([50]);
  });
  it("two presses at once: one key, one fee", async () => {
    await Promise.all([run(), run()]);
    expect(sent()).toEqual([[h.creates[0].key, 50], [h.creates[0].key, 50]]);
    expect(stored()).toBe(50);
  });
  it("two presses at once while the fee is being stopped: the second sends what the first stored", async () => {
    h.afterClaim = () => { h.rows.studio_platform_fee_settings = { enabled: false, fee_bps: 50 }; };
    await Promise.all([run(), run()]);
    expect(sent().map(([, fee]) => fee)).toEqual([50, 50]);
  });
});
it("two presses at once in Canada while the fee is being switched on: the second sends none, as the first did", async () => {
  arrange("CA");
  h.rows.studio_platform_fee_settings = { enabled: false, fee_bps: 50 };
  h.afterClaim = () => { h.rows.studio_platform_fee_settings = { enabled: true, fee_bps: 50 }; };
  await Promise.all([run(), run()]);
  expect(sent()).toEqual([[h.creates[0].key, null], [h.creates[0].key, null]]);
  expect(stored()).toBeNull();
});

describe("the switch changes between two presses (Canada, the studio's fee is on): another server claimed the payment after this one read it", () => {
  beforeEach(() => {
    arrange("CA"); vi.stubEnv("HONE_PLATFORM_FEE", "");
    h.beforeClaim = () => Object.assign(h.rows.payment_charge_attempts as Rec, { status: "pending_stripe", platform_fee_cents: 50 });
  });
  it("this press sends the stored fee, not none", async () => {
    expect(await run()).toMatchObject({ ok: true });
    expect([sent().map(([, fee]) => fee), stored()]).toEqual([[50], 50]);
  });
  it("the other server stored none: none is sent, also before migration 0597", async () => {
    for (const missing of [[], ["0597"]]) {
      arrange("CA"); h.missing = missing;
      h.beforeClaim = () => Object.assign(h.rows.payment_charge_attempts as Rec, { status: "pending_stripe" });
      expect(await run()).toMatchObject({ ok: true });
      expect(sent().map(([, fee]) => fee)).toEqual([null]);
    }
  });
  it.each([
    ["fails", async () => ({ data: null, error: { code: "57014" } })],
    ["throws", async () => { throw new Error("synthetic"); }],
    ["finds no row", async () => ({ data: null, error: null })],
  ])("the stored fee cannot be read (the read %s): this press sends nothing, and the next one sends the stored fee", async (_n, answer) => {
    h.storedFeeRead = answer;
    expect(await run()).toMatchObject({ ok: false, outcome: "blocked", message: expect.stringContaining("This press sent nothing") });
    expect(h.creates).toEqual([]);
    expect(await run()).toMatchObject({ ok: true });
    expect(sent().map(([, fee]) => fee)).toEqual([50]);
  });
  it("a read that never answers ends after two seconds, and nothing is sent", async () => {
    h.storedFeeRead = () => new Promise(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const answer = run();
      await vi.advanceTimersByTimeAsync(2000);
      expect(await answer).toMatchObject({ ok: false, outcome: "blocked" });
      expect(h.creates).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe("a live US payment never goes through without the fee", () => {
  it.each([
    ["the fee is not switched on for the studio", () => { h.rows.studio_platform_fee_settings = null; }],
    ["the switch of the platform is off", () => vi.stubEnv("HONE_PLATFORM_FEE", "")],
    ["migration 0597 is not applied", () => { h.missing = ["0597"]; }],
  ])("%s: refused before the claim, the operator is told, and the message says nothing was charged", async (_n, change) => {
    change();
    const r = await run();
    expect(r).toMatchObject({ ok: false, outcome: "blocked" });
    expect(r.ok === false && r.message).toBe("Nothing was charged. Card payments for treatments are not open for this studio yet. The studio owner can see what is needed in Settings, Payments.");
    expect(h.calls).toEqual([]);
    expect(h.alerts).toEqual([{ severity: "warning", event: "platform_fee_charge_refused" }]);
  });
  it.each(["on", ""])("sent earlier without a stored fee: not sent again (switch %j)", async (value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    Object.assign(h.rows.payment_charge_attempts as Rec, { status: "pending_stripe" });
    expect(await run()).toMatchObject({ ok: false, outcome: "needs_manual_review" });
    expect(h.creates).toEqual([]);
  });
});

describe("a studio with a recorded exemption takes card payments and pays no fee", () => {
  it.each([["US", "on"], ["US", ""], ["CA", "on"], ["CA", ""]] as const)("%s, switch %j: charged in full, without a fee and without an alert", async (country, value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    arrange(country); Object.assign(h, { exemption: "ex-1", neverPaid: country === "CA" && value === "on" }); h.rows.studio_platform_fee_settings = null;
    expect(await run()).toMatchObject({ ok: true, outcome: "succeeded" });
    expect(h.creates[0].params).toMatchObject({ amount: 10000 });
    expect(h.creates[0].params).not.toHaveProperty("application_fee_amount");
    expect([stored(), h.alerts]).toEqual([null, []]);
  });
  it.each(["on", ""])("an answer lost at Stripe: the repeat goes through under the exemption it was claimed with, also after it ended (switch %j)", async (value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    h.exemption = "ex-1"; h.rows.studio_platform_fee_settings = null;
    h.createError = new Stripe.errors.StripeConnectionError({ message: "synthetic" } as never);
    await run();
    (h.rows.payment_charge_attempts as Rec).status = "pending_stripe";
    Object.assign(h, { createError: null, exemption: null });
    expect(await run()).toMatchObject({ ok: true });
    expect(sent()).toEqual([[h.creates[0].key, null], [h.creates[0].key, null]]);
  });
});

describe("the switch of the whole platform", () => {
  it.each([undefined, "", "1", "true", "ON", " on", "on "])("%j is off: Canada takes the old claim and sends no fee, although the studio is enabled", async (value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    arrange("CA");
    expect(await run()).toMatchObject({ ok: true });
    expect(h.calls).toEqual(["claim", "create"]);
    expect(sent()[0][1]).toBeNull();
  });
  it.each(["US", "CA"] as const)("switched off after the first request (%s): the repeat still sends the stored fee", async (country) => {
    arrange(country);
    h.createError = new Stripe.errors.StripeConnectionError({ message: "synthetic" } as never);
    await run();
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    (h.rows.payment_charge_attempts as Rec).status = "pending_stripe";
    h.createError = null;
    await run();
    expect(sent()).toEqual([[h.creates[0].key, 50], [h.creates[0].key, 50]]);
  });
  it.each(["", "on"])("a fee never adds a database read of its own (switch %j)", async (value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    arrange("CA");
    await run();
    expect(h.reads.filter((table) => table.includes("platform_fee"))).toEqual([]);
    expect(h.reads).toHaveLength(10);
  });
});

// Constraint: a part payment, the card part of a mixed payment and a collected balance are each one attempt with its own amount.
describe.each(["US", "CA"] as const)("the fee is taken on the amount that goes through Stripe (%s)", (country) => {
  it.each([
    ["$100.00", 10000, 50], ["$200.00", 20000, 100], ["$1,000.00", 100000, 500],
    ["a part payment of $45.00", 4500, 23], ["$120.00 by card of a $200.00 visit, the rest in cash", 12000, 60], ["the last $80.00 of a balance", 8000, 40],
  ])("%s: %i cents sends %i cents", async (_name, amount, fee) => {
    arrange(country);
    (h.rows.payment_charge_attempts as Rec).amount_cents = amount;
    expect(await run()).toMatchObject({ ok: true });
    expect(h.creates).toHaveLength(1);
    expect(h.creates[0].params).toMatchObject({ amount, currency: country === "US" ? "usd" : "cad", application_fee_amount: fee });
    expect(stored()).toBe(fee);
  });
});

describe("Canada: the same fee once it is enabled, and nothing at all before that", () => {
  it.each([[10000, 50], [22500, 113]])("an enabled studio: %i cents sends a fee of %i cents in CAD", async (amount, fee) => {
    arrange("CA");
    (h.rows.payment_charge_attempts as Rec).amount_cents = amount;
    expect(await run()).toMatchObject({ ok: true });
    expect(h.creates[0].params).toMatchObject({ amount, currency: "cad", application_fee_amount: fee });
  });
  it("a studio that never took a card payment is refused like a US one: nothing claimed, nothing sent, Hone is told", async () => {
    arrange("CA"); h.neverPaid = true; h.rows.studio_platform_fee_settings = null;
    expect(await run()).toMatchObject({ ok: false, outcome: "blocked", message: expect.stringMatching(/^Nothing was charged\. Card payments for treatments are not open/) });
    expect([h.calls, h.creates]).toEqual([[], []]);
    expect(h.alerts).toHaveLength(1);
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    expect(await run()).toMatchObject({ ok: true });
    expect(h.creates[0].params).not.toHaveProperty("application_fee_amount");
  });
  it.each([true, false])("a studio that already takes card payments, without an enabled fee (live %s), is never refused and sends none", async (livemode) => {
    for (const change of [() => { h.missing = ["0597"]; }, () => { h.rows.studio_platform_fee_settings = null; }, () => { h.rows.studio_platform_fee_settings = { enabled: false, fee_bps: 50 }; }]) {
      arrange("CA", livemode); change();
      expect(await run()).toMatchObject({ ok: true });
      expect(h.calls.at(-1)).toBe("create");
      expect(h.creates[0].params).not.toHaveProperty("application_fee_amount");
      expect(h.alerts).toEqual([]);
    }
  });
});

describe("a payment that is not eligible, or a US test payment without the fee", () => {
  it("a US test payment of a studio without the fee goes on without one", async () => {
    arrange("US", false);
    h.rows.studio_platform_fee_settings = null;
    expect(await run()).toMatchObject({ ok: true });
    expect(h.creates[0].params).not.toHaveProperty("application_fee_amount");
  });
  it("under $1.00 the fee is nothing, and the payment goes through", async () => {
    (h.rows.payment_charge_attempts as Rec).amount_cents = 99;
    expect(await run()).toMatchObject({ ok: true });
    expect(h.creates[0].params).not.toHaveProperty("application_fee_amount");
  });
});
