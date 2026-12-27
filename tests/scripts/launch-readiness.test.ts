import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { botCheckProtects } from "@/lib/auth/bot-check";
import { platformFeeOn } from "@/lib/billing/platform-fee";
import { PRIVACY_VERSION_HEADER } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { BILLING_STRIPE_API_VERSION } from "@/lib/subscriptions/billing-client";
import { SAAS_BUSINESS_TAX_CODE } from "@/lib/subscriptions/checkout-session";
import { PLANS, billingRuntimeEnabled, isSelfServeCheckoutEnabled, signupPageOpen } from "@/lib/subscriptions/plans";
// @ts-expect-error - .mjs utility ships without type declarations
import * as readiness from "../../scripts/launch-readiness.mjs";

type Result = { name: string; verdict: string; why: string };
const { APPLIED_BY, CHECKS, EVENTS, PRICES, STRIPE_VERSION, TARGETS, TAX_CODE, main, policyVersion, PRIVACY_HEADER, privacyVersion, report } = readiness;
const check: (...args: unknown[]) => Promise<Result[]> = readiness.check;
const switches: (env: unknown) => [string, string][] = readiness.switches;
const applied: [string, string][] = Object.entries(APPLIED_BY);

const SITE = "https://hone.care";
const DAY = "2027-01-15", LATER = "2027-01-20";
const hex = "ab".repeat(16);
const KEYS = {
  NEXT_PUBLIC_APP_ORIGIN: SITE,
  HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_made_up", HONE_BILLING_ACCOUNT_ID: "acct_1", HONE_BILLING_WEBHOOK_SECRET: "whsec_made_up", HONE_BILLING_PORTAL_CONFIGURATION: "bpc_1",
  HONE_STRIPE_PRICE_SOLO: "price_solo", HONE_STRIPE_PRICE_STUDIO: "price_studio",
  NEXT_PUBLIC_SUPABASE_URL: "https://db.example", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-made-up", SUPABASE_SERVICE_ROLE_KEY: "service-made-up",
  TWILIO_ACCOUNT_SID: "AC" + hex, TWILIO_AUTH_TOKEN: hex, TWILIO_FROM_NUMBER: "+15005550006",
  TWILIO_HONE_ACCOUNT_SID: "AC" + "cd".repeat(16), TWILIO_HONE_AUTH_TOKEN: "ef".repeat(16), TWILIO_HONE_PRIMARY_PROFILE_SID: "BU" + hex, TWILIO_HONE_NOTIFICATION_EMAIL: "ops@example.test",
  HONE_TURNSTILE_SITE_KEY: "0x4AAAAAAAmade_up_key_12", UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "made-up",
};
type Env = Record<string, string | undefined>;
type Answer = { status?: number; body: unknown };
const price = (cents: number) => ({
  active: true, type: "recurring", livemode: true, currency: "usd", unit_amount: cents, tax_behavior: "unspecified", currency_options: { usd: {} },
  recurring: { interval: "month", interval_count: 1 }, product: { active: true, tax_code: TAX_CODE },
});
const hook = { url: SITE + "/api/billing/webhook", status: "enabled", api_version: STRIPE_VERSION, enabled_events: EVENTS };
const portal = {
  active: true,
  features: {
    payment_method_update: { enabled: true }, invoice_history: { enabled: true }, customer_update: { enabled: true, allowed_updates: ["address", "tax_id"] },
    subscription_cancel: { enabled: false }, subscription_update: { enabled: false },
  },
};
const tax = { status: "active", head_office: { address: { country: "US" } }, defaults: { tax_behavior: "inferred_by_currency", tax_code: TAX_CODE } };
const signIn = { disable_signup: false, mailer_autoconfirm: false, external: { email: true } };
const commands = Object.fromEntries(Object.values(APPLIED_BY).map((name) => ["/rpc/" + name, {}]));
const GOOD: Record<string, Answer> = {
  "/v1/account": { body: { id: "acct_1", country: "US", charges_enabled: true, payouts_enabled: true } },
  "/v1/prices/price_solo": { body: price(4900) }, "/v1/prices/price_studio": { body: price(9900) },
  "/v1/tax/settings": { body: tax }, "/v1/tax/registrations": { body: { data: [] } }, "/v1/webhook_endpoints": { body: { data: [hook] } },
  "/v1/billing_portal/configurations/bpc_1": { body: portal },
  "/rest/v1/": { body: { paths: commands } }, "/rest/v1/rpc/current_terms_version": { body: DAY }, "/rest/v1/rpc/current_privacy_version": { body: DAY }, ["/rest/v1/rpc/current_privacy_version#" + LATER]: { body: LATER },
  "/auth/v1/settings": { body: signIn }, "/terms": { body: "Terms" }, "/privacy": { body: "Privacy" },
};

const without = (file: string) => ({ "/rest/v1/": { body: { paths: { ...commands, ["/rpc/" + APPLIED_BY[file]]: undefined } } } });

async function go(over: { env?: Env; answers?: Record<string, Answer>; version?: string; privacy?: string } = {}) {
  const env = { ...KEYS, ...over.env };
  const answers = { ...GOOD, ...over.answers };
  const fetchImpl = vi.fn(async (url: string, init: { method: string; headers?: Record<string, string> }) => {
    expect(init.method).toBe("GET");
    const path = new URL(url).pathname + (init.headers?.[PRIVACY_HEADER] ? "#" + init.headers[PRIVACY_HEADER] : "");
    const { status = 200, body } = answers[path] ?? { body: path.startsWith("/2010-04-01/") ? { status: "active" } : { data: [] } };
    return new Response(typeof body === "string" && !path.includes("/rpc/") ? body : JSON.stringify(body), { status });
  });
  const results = await check(env, { fetchImpl: fetchImpl as never, version: over.version ?? DAY, privacy: over.privacy ?? LATER, database: true });
  return { of: (name: string) => results.find((r) => r.name === name)!, results, text: report(env, results), fetchImpl };
}

describe("the readiness command", () => {
  it("knows the same prices, tax code, Stripe version, events and Terms version as the application", () => {
    expect(PRICES).toEqual(Object.fromEntries(Object.values(PLANS).map((plan) => [plan.priceEnvName, plan.unitAmount])));
    expect([TAX_CODE, STRIPE_VERSION, policyVersion(), privacyVersion(), PRIVACY_HEADER]).toEqual([SAAS_BUSINESS_TAX_CODE, BILLING_STRIPE_API_VERSION, POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON, PRIVACY_VERSION_HEADER]);
    const written = readFileSync("docs/billing/ACTIVATION-RUNBOOK.md", "utf8").split("<!-- webhook-events -->")[1];
    expect([...written.matchAll(/`([a-z_.]+)`/g)].map(([, event]) => event).sort()).toEqual([...EVENTS].sort());
  });

  it("names the file of each command it looks for", () => {
    expect(Object.keys(APPLIED_BY)).toEqual(expect.arrayContaining(["0597", "0602", "0650", "0652", "0660", "0666"]));
    for (const [file, command] of applied) {
      const name = readdirSync("supabase/migrations").find((f) => f.startsWith(file + "_"))!;
      expect(readFileSync("supabase/migrations/" + name, "utf8"), command).toMatch(new RegExp(`create (or replace )?function public\\.${command}\\b`));
    }
  });

  it("passes all fourteen when everything is right, and only reads", async () => {
    const { results } = await go();
    expect(results.map((r) => [r.name, r.verdict])).toEqual(CHECKS.map(([name]: [string]) => [name, "PASS"]));
    expect(results).toHaveLength(14);
  });

  it("says NOT CONFIGURED for all of them when nothing is set, and asks nobody", async () => {
    const fetchImpl = vi.fn();
    const results = await check({}, { fetchImpl, version: DAY, privacy: LATER });
    expect(new Set(results.map((r) => r.verdict))).toEqual(new Set(["NOT CONFIGURED"]));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never prints a value", async () => {
    for (const status of [200, 401, 403, 500]) {
      const answers = Object.fromEntries(Object.entries(GOOD).map(([path, a]) => [path, { ...a, status }]));
      const { text } = await go({ answers, env: { HONE_BILLING_ACCEPTANCE_EMAILS: "buyer@example.test" } });
      for (const [name, value] of Object.entries(KEYS)) if (name !== "NEXT_PUBLIC_APP_ORIGIN") expect(text, name).not.toContain(value);
      expect(text).not.toContain("buyer@example.test");
    }
  });

  it.each<[string, string, string, Parameters<typeof go>[0]]>([
    ["Stripe account", "FAIL", "another account", { env: { HONE_BILLING_ACCOUNT_ID: "acct_2" } }],
    ["Stripe account", "NOT CONFIGURED", "may not read", { answers: { "/v1/account": { status: 403, body: {} } } }],
    ["Billing key permissions", "FAIL", "may not read: subscriptions", { answers: { "/v1/subscriptions": { status: 403, body: {} } } }],
    ["Billing key permissions", "FAIL", "same key", { env: { STRIPE_SECRET_KEY: KEYS.HONE_BILLING_STRIPE_SECRET_KEY } }],
    ["Prices", "FAIL", "HONE_STRIPE_PRICE_STUDIO", { answers: { "/v1/prices/price_studio": { body: price(4900) } } }],
    ["Prices", "FAIL", "in this mode", { answers: { "/v1/prices/price_solo": { body: { ...price(4900), livemode: false } } } }],
    ["Tax on the prices", "FAIL", "inside the price", { answers: { "/v1/prices/price_solo": { body: { ...price(4900), tax_behavior: "inclusive" } } } }],
    ["Tax settings", "FAIL", "not active", { answers: { "/v1/tax/settings": { body: { ...tax, status: "pending" } } } }],
    ["Webhook", "NOT CONFIGURED", "no webhook", { answers: { "/v1/webhook_endpoints": { body: { data: [] } } } }],
    ["Webhook", "FAIL", "events missing: invoice.upcoming", { answers: { "/v1/webhook_endpoints": { body: { data: [{ ...hook, enabled_events: EVENTS.filter((e: string) => e !== "invoice.upcoming") }] } } } }],
    ["Webhook", "FAIL", "disabled", { answers: { "/v1/webhook_endpoints": { body: { data: [{ ...hook, status: "disabled" }] } } } }],
    ["Customer portal", "FAIL", "cancelling in Stripe is on", { answers: { "/v1/billing_portal/configurations/bpc_1": { body: { ...portal, features: { ...portal.features, subscription_cancel: { enabled: true } } } } } }],
    ["Published agreement", "NOT CONFIGURED", "draft", { version: "draft-2026-12-25" }],
    ["Published agreement", "FAIL", "0596", { answers: { "/rest/v1/rpc/current_terms_version": { body: "2026-05-22" } } }],
    ["Published agreement", "NOT CONFIGURED", "draft", { privacy: "draft-2026-12-26" }],
    ["Published agreement", "FAIL", "0596", { answers: { "/rest/v1/rpc/current_privacy_version": { body: LATER } } }],
    ["Published agreement", "FAIL", "0664", { answers: { ["/rest/v1/rpc/current_privacy_version#" + LATER]: { body: DAY } } }],
    ["Published agreement", "FAIL", "not the version", { answers: { "/terms": { body: "Draft, not published." } } }],
    ["Database", "FAIL", "not applied: 0652", { answers: { "/rest/v1/": { body: { paths: { ...commands, ["/rpc/" + APPLIED_BY["0652"]]: undefined } } } } }],
    ["Webhook", "FAIL", "events missing: refund.failed", { answers: { "/v1/webhook_endpoints": { body: { data: [{ ...hook, enabled_events: EVENTS.filter((e: string) => e !== "refund.failed") }] } } } }],
    ["Webhook", "FAIL", "more than these 14", { answers: { "/v1/webhook_endpoints": { body: { data: [{ ...hook, enabled_events: [...EVENTS, "charge.refunded"] }] } } } }],
    ...["0650", "0660", "0661", "0662", "0663", "0666"].map((file): [string, string, string, Parameters<typeof go>[0]] => ["Database", "FAIL", "not applied: " + file, { answers: without(file) }]),
    ["Prices", "FAIL", "HONE_STRIPE_EARLIER_PRICES has 1 wrong", { env: { HONE_STRIPE_EARLIER_PRICES: "price_a:solo:4900,price_b:solo" } }],
    ["Application fees", "FAIL", "0666 is not applied", { env: { HONE_PLATFORM_FEE: "on" }, answers: without("0666") }],
    ["Sign-in", "FAIL", "no new accounts", { answers: { "/auth/v1/settings": { body: { ...signIn, disable_signup: true } } } }],
    ["Texting, older account", "FAIL", "refuses", { answers: { ["/2010-04-01/Accounts/" + KEYS.TWILIO_ACCOUNT_SID + ".json"]: { status: 401, body: {} } } }],
    ["Texting, new studios", "FAIL", "older account", { env: { TWILIO_HONE_ACCOUNT_SID: KEYS.TWILIO_ACCOUNT_SID } }],
    ["Texting, new studios", "FAIL", "remove them: TWILIO_US_ACCOUNT_SID", { env: { TWILIO_US_ACCOUNT_SID: KEYS.TWILIO_ACCOUNT_SID } }],
    ["Application fees", "FAIL", "neither on nor off", { env: { HONE_PLATFORM_FEE: "true" } }],
    ["Public sign-up protection", "FAIL", "test key", { env: { HONE_TURNSTILE_SITE_KEY: "1x00000000000000000000AA" } }],
  ])("%s: %s when %s", async (name, verdict, why, over) => {
    const result = (await go(over)).of(name);
    expect([result.verdict, result.why]).toEqual([verdict, expect.stringContaining(why)]);
  });

  it("a service that does not answer is a FAIL and not a crash", async () => {
    const results = await check(KEYS, { fetchImpl: vi.fn(async () => { throw new Error("offline " + KEYS.HONE_BILLING_STRIPE_SECRET_KEY); }) as never, version: DAY });
    expect(results.find((r) => r.name === "Prices")).toMatchObject({ verdict: "FAIL", why: expect.stringContaining("no answer") });
    expect(report(KEYS, results)).not.toContain(KEYS.HONE_BILLING_STRIPE_SECRET_KEY);
  });
});

describe("nobody is asked before the site is named", () => {
  const DB = ["--database", "db.example"];
  const start = async (argv: string[], env: Env = KEYS) => {
    const fetchImpl = vi.fn(async (url: string) => new Response(JSON.stringify({ url }), { status: 500 }));
    const said: string[] = [];
    const code = await main(argv, env, { say: (line: string) => said.push(line), fetchImpl, version: DAY, privacy: LATER, askFor: async (given: Env) => given });
    return { code, said: said.join("\n"), asked: [...new Set(fetchImpl.mock.calls.map(([url]) => new URL(url).host))] };
  };
  const kappa = { ...KEYS, NEXT_PUBLIC_APP_ORIGIN: TARGETS.kappa.origin, HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_made_up" };

  it.each<[string, string[], Env]>([
    ["no target", [], KEYS],
    ["only a database", DB, KEYS],
    ["an unknown target", ["--target", "live"], KEYS],
    ["a target without a name", ["--target"], KEYS],
    ["an unknown word", ["--target", "production", "--force"], KEYS],
    ["the test site's name with the live site's settings", ["--target", "kappa", ...DB], KEYS],
    ["the live site's name with the test site's settings", ["--target", "production", ...DB], kappa],
    ["a test key on the live site", ["--target", "production"], { ...KEYS, HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_made_up" }],
    ["no site address in the settings", ["--target", "kappa"], { ...kappa, NEXT_PUBLIC_APP_ORIGIN: undefined }],
    ["another database than the settings have", ["--target", "production", "--database", "other.example"], KEYS],
    ["a database without a name", ["--target", "production", "--database"], KEYS],
  ])("%s: stops, and nobody was asked", async (_name, argv, env) => {
    const { code, said, asked } = await start(argv, env);
    expect([code, asked]).toEqual([2, []]);
    expect(said).toContain("Nothing was asked.");
  });

  it("a named site without a named database leaves the database alone and says so", async () => {
    const { said, asked } = await start(["--target", "production"]);
    expect(asked).not.toContain("db.example");
    expect(said.match(/the database was not asked/g)).toHaveLength(4);
  });

  it("both names: the database is asked too", async () => {
    expect((await start(["--target", "production", ...DB])).asked).toContain("db.example");
    expect((await start(["--target", "kappa", ...DB], kappa)).asked).toContain("db.example");
  });
});

describe("entering every key opens nothing", () => {
  const live = { ...KEYS, VERCEL: "1", VERCEL_ENV: "production" };

  it("no sale, no billing, no texting purchase, no fee", () => {
    expect(botCheckProtects(live)).toBe(true);
    expect([signupPageOpen(live), isSelfServeCheckoutEnabled(live), billingRuntimeEnabled(live)]).toEqual([false, false, false]);
    expect(switches(live).map(([, state]) => state)).toEqual(Array(6).fill("off"));
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    expect(platformFeeOn()).toBe(false);
    vi.unstubAllEnvs();
  });

  it("each switch turns on only itself", () => {
    const on = { HONE_BILLING_RUNTIME_ENABLED: "true", HONE_BILLING_ACCEPTANCE_EMAILS: "a@example.test", HONE_SELF_SERVE_CHECKOUT_ENABLED: "true", TWILIO_HONE_REGISTRATION_ENABLED: "true", TWILIO_HONE_SENDING_ENABLED: "true", HONE_PLATFORM_FEE: "on" };
    for (const [name, value] of Object.entries(on)) {
      expect(switches({ ...live, [name]: value }).filter(([, state]) => state.startsWith("ON")).map(([n]) => n)).toEqual([name]);
    }
    expect(signupPageOpen({ ...live, HONE_BILLING_RUNTIME_ENABLED: "true" })).toBe(false);
  });
});
