// Hone subscription billing runs in exactly one Stripe mode, set by the configured key: sk_test_ and rk_test_ are test,
// sk_live_ and rk_live_ are live, anything else fails closed. Every Stripe object Hone reads for billing must be in that mode.
// Each block proves both directions: the matching mode is accepted, and a mismatch is refused under either key.

import { readFileSync } from "node:fs";
import path from "node:path";
import Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { billingMode, isBillingLive, matchesBillingMode } from "@/lib/subscriptions/billing-mode";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { readBillingInvoices, readBillingProfile } from "@/lib/subscriptions/billing-overview";
import { createSubscriptionCheckout, priceRefusal } from "@/lib/subscriptions/checkout-session";
import { acceptBillingInvoice, type PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";
import { decideBillingEvent, handleBillingWebhook, type KnownState } from "@/lib/subscriptions/webhook";
import { PLANS } from "@/lib/subscriptions/plans";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, event, fakeBilling, price, subscription, untaxed } from "./helpers/fake-billing-client";

const TEST = { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_fixture" };
const LIVE = { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_fixture" };
const withKey = (key: string) => ({ ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: key });
const MODES = [
  ["test", TEST, false],
  ["live", LIVE, true],
  ["restricted test", withKey("rk_test_fixture"), false],
  ["restricted live", withKey("rk_live_fixture"), true],
] as const;

describe("the configured key decides the mode, and nothing else does", () => {
  it("sk_test_ is test and sk_live_ is live", () => {
    expect(billingMode(TEST)).toBe("test");
    expect(billingMode(LIVE)).toBe("live");
    expect(isBillingLive(TEST)).toBe(false);
    expect(isBillingLive(LIVE)).toBe(true);
  });

  it.each(MODES)("a %s key has that mode", (_m, env, live) => {
    expect(isBillingLive(env)).toBe(live);
    expect(matchesBillingMode(env, live)).toBe(true);
    expect(matchesBillingMode(env, !live)).toBe(false);
  });

  it.each([undefined, "", "rk_x", "rk_live", "xrk_live_x", "RK_LIVE_x", " rk_live_x", "pk_live_x", "pk_test_x", "whsec_x", "SK_LIVE_x", " sk_live_x", "live"])(
    "fails closed for %j",
    (key) => {
      const env = { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: key };
      expect(() => billingMode(env)).toThrow(/must be a Stripe server key/);
      expect(() => matchesBillingMode(env, false)).toThrow();
      expect(() => matchesBillingMode(env, true)).toThrow();
    },
  );

  it("matches only the configured mode, in both directions", () => {
    expect(matchesBillingMode(TEST, false)).toBe(true);
    expect(matchesBillingMode(TEST, true)).toBe(false);
    expect(matchesBillingMode(LIVE, true)).toBe(true);
    expect(matchesBillingMode(LIVE, false)).toBe(false);
  });

  it("the billing client accepts a test or a live key, secret or restricted, and refuses anything else", () => {
    const base = { HONE_BILLING_WEBHOOK_SECRET: "whsec_fixture" };
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_fixture" })).not.toThrow();
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_fixture", HONE_BILLING_ACCOUNT_ID: "acct_fixture" })).not.toThrow();
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "rk_test_fixture" })).not.toThrow();
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_fixture", HONE_BILLING_ACCOUNT_ID: "acct_fixture" })).not.toThrow();
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "pk_live_fixture", HONE_BILLING_ACCOUNT_ID: "acct_fixture" })).toThrow(/server key/);
    expect(() => createBillingStripeClient({ ...base })).toThrow(/not set/);
  });

  it("G13: a live key needs the billing account id; a test key does not", () => {
    const base = { HONE_BILLING_WEBHOOK_SECRET: "whsec_fixture" };
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_fixture" })).toThrow(/HONE_BILLING_ACCOUNT_ID/);
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_fixture" })).toThrow(/HONE_BILLING_ACCOUNT_ID/);
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_fixture", HONE_BILLING_ACCOUNT_ID: "" })).toThrow(/HONE_BILLING_ACCOUNT_ID/);
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_fixture", HONE_BILLING_ACCOUNT_ID: "acct_fixture" })).not.toThrow();
    expect(() => createBillingStripeClient({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_fixture" })).not.toThrow();
  });
});

describe("Checkout price", () => {
  it.each(MODES)("%s key: a price in the same mode is accepted", (_m, _env, live) => {
    expect(priceRefusal(price({ livemode: live }), SOLO_PRICE, PLANS.solo, live)).toBeNull();
  });
  it.each(MODES)("%s key: a price in the other mode is refused", (_m, _env, live) => {
    expect(priceRefusal(price({ livemode: !live }), SOLO_PRICE, PLANS.solo, live)).toBe("price_mode_mismatch");
  });

  const run = (env: typeof TEST, livemode: boolean) => {
    const client = fakeBilling({ prices: { [SOLO_PRICE]: price({ livemode }) } });
    return createSubscriptionCheckout({
      client, env, plan: "solo", origin: "https://hone.example.test", nowSeconds: 1_800_000_000,
      user: { id: "11111111-1111-4111-8111-111111111111", email: "owner@example.test" },
    }).then((result) => ({ result, client }));
  };
  it.each(MODES)("%s key: opens Checkout for a same-mode price, refuses the other mode before any session", async (_m, env, live) => {
    const ok = await run(env, live);
    expect(ok.result).toMatchObject({ ok: true });
    const bad = await run(env, !live);
    expect(bad.result).toEqual({ ok: false, reason: "price_mode_mismatch" });
    expect(bad.client.calls.createCheckoutSession).toEqual([]);
  });
  it("an invalid key opens no Checkout", async () => {
    const client = fakeBilling({ prices: { [SOLO_PRICE]: price() } });
    const result = await createSubscriptionCheckout({
      client, env: { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "pk_live_x" }, plan: "solo",
      origin: "https://hone.example.test", nowSeconds: 1_800_000_000,
      user: { id: "11111111-1111-4111-8111-111111111111", email: "owner@example.test" },
    });
    expect(result).toEqual({ ok: false, reason: "checkout_unavailable" });
    expect(client.calls.createCheckoutSession).toEqual([]);
  });
});

describe("webhook decision", () => {
  const FRESH: KnownState = { eventProcessed: false, subscription: null, userStudioCreationUnlocked: false };
  const decide = (env: typeof TEST, eventLive: boolean, subLive: boolean, priceLive = subLive) =>
    decideBillingEvent({
      env, known: FRESH,
      event: event({ livemode: eventLive }),
      subscription: subscription({ livemode: subLive }, { livemode: priceLive }),
    });

  it.each(MODES)("%s key: a same-mode event and subscription apply", (_m, env, live) => {
    expect(decide(env, live, live)).toMatchObject({ kind: "apply" });
  });
  it.each(MODES)("%s key: an event in the other mode is refused", (_m, env, live) => {
    expect(decide(env, !live, live)).toEqual({ kind: "refused", reason: "event_mode_mismatch" });
  });
  it.each(MODES)("%s key: a subscription in the other mode is refused", (_m, env, live) => {
    expect(decide(env, live, !live)).toEqual({ kind: "refused", reason: "subscription_mode_mismatch" });
  });

  const RAW = '{"id":"evt_1"}';
  const SIG = "t=1,v1=ok";
  const lookups = {
    lookupEvent: async () => false,
    lookupState: async () => ({ subscription: null, userStudioCreationUnlocked: false }),
  };
  it.each(MODES)("%s key: the route refuses an other-mode event before refetching anything", async (_m, env, live) => {
    const client = fakeBilling({ signed: { rawBody: RAW, signature: SIG, event: event({ livemode: !live }) }, subscription: subscription({ livemode: !live }) });
    const out = await handleBillingWebhook({ rawBody: RAW, signature: SIG, client, env, ...lookups });
    expect(out).toEqual({ http: 200, decision: { kind: "refused", reason: "event_mode_mismatch" } });
    expect(client.calls.retrieveSubscription).toEqual([]);
  });
  it.each(MODES)("%s key: the route applies a same-mode event", async (_m, env, live) => {
    const sub = subscription({ livemode: live }, { livemode: live });
    const client = fakeBilling({ signed: { rawBody: RAW, signature: SIG, event: event({ livemode: live }) }, subscription: sub });
    const out = await handleBillingWebhook({ rawBody: RAW, signature: SIG, client, env, ...lookups });
    expect(out).toMatchObject({ http: 200, decision: { kind: "apply" } });
  });
  it("a bad signature is still refused first, whatever the mode", async () => {
    const client = fakeBilling({ signed: { rawBody: RAW, signature: SIG, event: event({ livemode: true }) } });
    const out = await handleBillingWebhook({ rawBody: RAW, signature: "t=1,v1=forged", client, env: LIVE, ...lookups });
    expect(out).toEqual({ http: 400, error: "invalid_signature" });
  });
});

describe("paid invoice provisioning", () => {
  const USER = "11111111-1111-4111-8111-111111111111";
  const ATTEMPT = "22222222-2222-4222-8222-222222222222";
  function setup(env: typeof TEST, live: boolean) {
    const sub = subscription(
      { id: "sub_a", customer: "cus_a", livemode: live, metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" } },
      { id: SOLO_PRICE, unit_amount: 4900, livemode: live },
    );
    const invoice = {
      id: "in_a", subscription: "sub_a", customer: "cus_a", reason: "subscription_create", status: "paid", currency: "usd",
      ...untaxed(), live, price: SOLO_PRICE as string | null,
    };
    const evt: BillingEvent = {
      id: "evt_a", type: "invoice.paid", created: 1_800_000_000, livemode: live,
      object: { id: "in_a", mode: null, client_reference_id: null, subscription: "sub_a", metadata: {} },
    };
    const apply = vi.fn<(command: PaidInvoiceCommand) => Promise<string>>(async () => "provisioned");
    const client = {
      constructEvent: () => evt,
      readInvoice: async () => invoice,
      retrieveSubscription: async () => sub,
    };
    return { sub, invoice, evt, apply, run: () => acceptBillingInvoice("raw", "sig", client as never, env, apply) };
  }

  it.each(MODES)("%s key: a same-mode paid invoice sends ONE provisioning command", async (_m, env, live) => {
    const s = setup(env, live);
    expect(await s.run()).toBe(200);
    expect(s.apply).toHaveBeenCalledTimes(1);
  });
  it.each(MODES)("%s key: an other-mode event, invoice, subscription or price provisions nothing", async (_m, env, live) => {
    const flips: Array<(s: ReturnType<typeof setup>) => void> = [
      (s) => { s.evt.livemode = !live; },
      (s) => { s.invoice.live = !live; },
      (s) => { s.sub.livemode = !live; },
      (s) => { s.sub.items[0].price.livemode = !live; },
    ];
    for (const flip of flips) {
      const s = setup(env, live);
      flip(s);
      await s.run();
      expect(s.apply).not.toHaveBeenCalled();
    }
  });
  it("an invalid key provisions nothing", async () => {
    const s = setup({ ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "pk_live_x" }, true);
    await expect(s.run()).rejects.toThrow();
    expect(s.apply).not.toHaveBeenCalled();
  });
});

describe("owner billing overview", () => {
  const stripe = new Stripe("sk_test_local_fixture");
  afterEach(() => vi.restoreAllMocks());
  function stub(live: boolean) {
    const customer = { id: "cus_1", livemode: live, invoice_settings: { default_payment_method: null }, tax_ids: { data: [] } };
    const sub = { id: "sub_1", customer: "cus_1", livemode: live, default_payment_method: null, status: "active",
      items: { data: [{ current_period_end: 1900000000 }] }, collection_method: "charge_automatically" };
    const invoice = { id: "in_1", customer: "cus_1", livemode: live, parent: { subscription_details: { subscription: "sub_1" } },
      currency: "usd", total: 4900, amount_remaining: 0, status: "paid", created: 1800000000, effective_at: null,
      invoice_pdf: null, hosted_invoice_url: null };
    vi.spyOn(Object.getPrototypeOf(stripe.customers), "retrieve").mockResolvedValue(customer);
    vi.spyOn(Object.getPrototypeOf(stripe.subscriptions), "retrieve").mockResolvedValue(sub);
    vi.spyOn(Object.getPrototypeOf(stripe.invoices), "list").mockResolvedValue({ data: [invoice], has_more: false });
  }
  it.each([false, true])("objects in the configured mode (live=%s) are read", async (live) => {
    stub(live);
    await expect(readBillingProfile(stripe, "cus_1", "sub_1", live)).resolves.toMatchObject({ hasMethod: false });
    await expect(readBillingInvoices(stripe, "cus_1", "sub_1", live)).resolves.toMatchObject({ rows: [{ id: "in_1" }] });
  });
  it.each([false, true])("objects in the other mode (configured live=%s) are refused", async (live) => {
    stub(!live);
    await expect(readBillingProfile(stripe, "cus_1", "sub_1", live)).rejects.toThrow("Unexpected");
    await expect(readBillingInvoices(stripe, "cus_1", "sub_1", live)).rejects.toThrow("Unexpected");
  });
});

describe("source pins", () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
  it("no subscription module keeps a hard-coded sandbox-only refusal", () => {
    for (const f of ["billing-client", "billing-overview", "checkout-session", "paid-signup", "webhook"]) {
      const src = read(`lib/subscriptions/${f}.ts`);
      expect(src, f).not.toMatch(/\|\|\s*[\w.]*livemode\s*(\|\||\)|;)/);
      expect(src, f).not.toMatch(/!\s*[\w.]*\.livemode\b/);
      expect(src, f).not.toMatch(/sk_test_/);
    }
  });
  it("the billing key prefix is read in exactly one place", () => {
    const hits = ["billing-client", "billing-overview", "checkout-session", "paid-signup", "webhook", "plans"]
      .filter((f) => /sk_(test|live)_/.test(read(`lib/subscriptions/${f}.ts`)));
    expect(hits).toEqual([]);
    expect(read("lib/subscriptions/billing-mode.ts")).toMatch(/sk_test_[\s\S]*sk_live_/);
  });
  it("studio Connect treatment payments never read the subscription billing mode, and subscription billing never reads the Connect keys", () => {
    for (const f of ["lib/billing/session-payment-charge.ts", "lib/billing/payment-webhook-reconciliation.ts", "lib/billing/payment-refund.ts"]) {
      expect(read(f), f).not.toMatch(/subscriptions\/billing-mode|HONE_BILLING_STRIPE_SECRET_KEY/);
    }
    for (const f of ["billing-mode", "billing-client"]) {
      expect(read(`lib/subscriptions/${f}.ts`).replaceAll("HONE_BILLING_STRIPE_SECRET_KEY", ""), f).not.toMatch(/STRIPE_SECRET_KEY/);
    }
  });
});
