import { describe, expect, it } from "vitest";
import {
  acceptanceListActive, billingRuntimeEnabled, checkoutAllowedFor, isSelfServeCheckoutEnabled, restartCheckoutAllowed, signupPageOpen,
} from "@/lib/subscriptions/plans";

const LISTED = "buyer+launch@example.test";
const INSTALLED = {
  HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_fixture", HONE_BILLING_ACCOUNT_ID: "acct_fixture", HONE_BILLING_WEBHOOK_SECRET: "whsec_fixture",
  HONE_STRIPE_PRICE_SOLO: "price_1Solo", HONE_STRIPE_PRICE_STUDIO: "price_1Studio", HONE_BILLING_PORTAL_CONFIGURATION: "bpc_fixture",
  VERCEL: "1", VERCEL_ENV: "production", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care",
};
const PUBLIC = { HONE_SELF_SERVE_CHECKOUT_ENABLED: "true", HONE_TURNSTILE_SITE_KEY: "0x4AAAAAAAfixturefixture01" };
const LIST = { HONE_BILLING_ACCEPTANCE_EMAILS: LISTED };
const RUNTIME = { HONE_BILLING_RUNTIME_ENABLED: "true" };

/** Names of the parts that are open. */
function open(env: Record<string, string>): string[] {
  return Object.entries({
    publicPages: isSelfServeCheckoutEnabled(env),
    list: acceptanceListActive(env),
    signupPage: signupPageOpen(env),
    firstPurchaseByAnyone: checkoutAllowedFor(env, "stranger@example.test"),
    firstPurchaseByListed: checkoutAllowedFor(env, LISTED),
    webhookAndJobs: billingRuntimeEnabled(env),
    restart: restartCheckoutAllowed(env),
  }).filter(([, on]) => on).map(([name]) => name);
}

describe("the launch switches at the production address, with every live credential installed", () => {
  it.each<[string, Record<string, string>, string[]]>([
    ["no switch", {}, []],
    ["all three written as off", { HONE_SELF_SERVE_CHECKOUT_ENABLED: "false", HONE_BILLING_ACCEPTANCE_EMAILS: "", HONE_BILLING_RUNTIME_ENABLED: "false" }, []],
    ["the runtime alone", RUNTIME, ["webhookAndJobs", "restart"]],
    ["the list alone", LIST, ["list", "signupPage", "firstPurchaseByListed", "webhookAndJobs", "restart"]],
    ["public sales alone", PUBLIC, ["publicPages", "signupPage", "firstPurchaseByAnyone", "firstPurchaseByListed", "webhookAndJobs", "restart"]],
    ["public sales without the bot check: closed for buyers, open for studios that already paid", { HONE_SELF_SERVE_CHECKOUT_ENABLED: "true" }, ["webhookAndJobs", "restart"]],
    ["a list with one malformed address", { HONE_BILLING_ACCEPTANCE_EMAILS: LISTED + ",*" }, []],
    ["switches written another way", { HONE_SELF_SERVE_CHECKOUT_ENABLED: "TRUE", HONE_BILLING_RUNTIME_ENABLED: "1" }, []],
  ])("%s", (_name, switches, expected) => {
    expect(open({ ...INSTALLED, ...switches })).toEqual(expected);
  });

  it("without the webhook secret nobody can pay, whatever is on", () => {
    const parts = open({ ...INSTALLED, ...PUBLIC, ...LIST, ...RUNTIME, HONE_BILLING_WEBHOOK_SECRET: "" });
    expect(parts).not.toEqual(expect.arrayContaining(["firstPurchaseByAnyone"]));
    expect(parts).not.toEqual(expect.arrayContaining(["firstPurchaseByListed"]));
    expect(parts).not.toEqual(expect.arrayContaining(["restart"]));
  });

  it.each(["preview", "development"])("a Vercel %s deployment sells nothing with every switch on", (VERCEL_ENV) => {
    expect(open({ ...INSTALLED, ...PUBLIC, ...LIST, ...RUNTIME, VERCEL_ENV })).toEqual(["webhookAndJobs"]);
  });
});
