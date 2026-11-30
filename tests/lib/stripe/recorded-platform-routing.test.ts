import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// HON-90 (Codex P1 SgXX, TReG): which platform owns an account is RECORDED on the (studio, mode) settings row (0402 stripe_platform), and every
// site resolves by (studio, the deployment's mode): exactly one row, never the other mode's. Rows live in an in-memory table that EVALUATES
// the query's filters, so a dropped mode or studio filter returns the wrong rows and fails here.
import { fakeSettingsAdmin, newFakeSettings, type SettingsRow } from "./helpers/fake-settings-admin";
const h = vi.hoisted(() => ({ jurisdiction: null as unknown, fake: null as unknown as ReturnType<typeof newFakeSettings>, forCalls: [] as string[] }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => h.jurisdiction }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeSettingsAdmin(h.fake) }));
const clients = vi.hoisted(() => ({ ca: { who: "CA" }, us: { who: "US" } }));
vi.mock("@/lib/stripe/server", () => ({
  getStripe: () => clients.ca,
  getStripeFor: (p: string) => { h.forCalls.push(p); return p === "US" ? clients.us : clients.ca; },
}));

import { StripePlatformUnavailableError, requireStripeForStudio, resolveStudioPlatform } from "@/lib/stripe/studio-platform";
import { runWithWebhookPlatform, usWebhookStudioPlatform } from "@/lib/stripe/webhook-platform";

const body = (n: string) => n.padEnd(40, "A1b2C3d4E5");
const envFor = (mode: "test" | "live") => ({ STRIPE_SECRET_KEY: `sk_${mode}_${body("ca")}`, STRIPE_SECRET_KEY_US: `sk_${mode}_${body("us")}` });
const US = { ok: true, jurisdiction: { country: "US", currency: "usd" } };
const CA = { ok: true, jurisdiction: { country: "CA", currency: "cad" } };
const S = "studio-1";
const row = (acct: string | null, livemode: boolean | null, platform: unknown, studio = S): SettingsRow => ({ studio_id: studio, stripe_livemode: livemode, stripe_account_id: acct, stripe_platform: platform });
const ok = (platform: "CA" | "US") => ({ ok: true, platform });
const no = (reason: string) => ({ ok: false, reason });

beforeEach(() => { h.fake = newFakeSettings(); h.jurisdiction = US; h.forCalls.length = 0; });

// ---------------------------------------------------------------------------------------------------------------------------------
// THE MATRIX. Studio fixtures x deployment mode x purpose x payment identity, each result written out (no oracle that re-derives it).
// ---------------------------------------------------------------------------------------------------------------------------------
type Case = { name: string; j: unknown; rows: SettingsRow[]; mode: "test" | "live"; purpose: "existing_account" | "new_money"; payment?: { accountId: string | null; livemode: boolean }; want: unknown };
const MIXED_US_STUDIO = [row("acct_t", false, "CA"), row("acct_l", true, "US")]; // a legacy CA-owned TEST account and a new US-owned LIVE account
const MIXED_CA_STUDIO = [row("acct_t", false, "US"), row("acct_l", true, "CA")];
const CASES: Case[] = [
  // The TReG case: a US studio holding a CA-owned test account and a US-owned live account.
  { name: "US studio, CA test + US live; deployment TEST; servicing", j: US, rows: MIXED_US_STUDIO, mode: "test", purpose: "existing_account", want: ok("CA") },
  { name: "  ... deployment TEST; new money refuses (CA-owned account, US country)", j: US, rows: MIXED_US_STUDIO, mode: "test", purpose: "new_money", want: no("platform_mismatch") },
  { name: "  ... deployment TEST; refund of the test payment", j: US, rows: MIXED_US_STUDIO, mode: "test", purpose: "existing_account", payment: { accountId: "acct_t", livemode: false }, want: ok("CA") },
  { name: "  ... deployment LIVE; servicing is US and is NOT a platform_mismatch", j: US, rows: MIXED_US_STUDIO, mode: "live", purpose: "existing_account", want: ok("US") },
  { name: "  ... deployment LIVE; new money is US", j: US, rows: MIXED_US_STUDIO, mode: "live", purpose: "new_money", want: ok("US") },
  { name: "  ... deployment LIVE; refund of the live payment", j: US, rows: MIXED_US_STUDIO, mode: "live", purpose: "existing_account", payment: { accountId: "acct_l", livemode: true }, want: ok("US") },
  { name: "  ... deployment LIVE; a payment on the TEST account refuses (wrong account)", j: US, rows: MIXED_US_STUDIO, mode: "live", purpose: "existing_account", payment: { accountId: "acct_t", livemode: true }, want: no("account_mismatch") },
  { name: "  ... deployment LIVE; a payment recorded in the other mode refuses", j: US, rows: MIXED_US_STUDIO, mode: "live", purpose: "existing_account", payment: { accountId: "acct_l", livemode: false }, want: no("account_mismatch") },
  { name: "  ... deployment TEST; a payment on the live account refuses", j: US, rows: MIXED_US_STUDIO, mode: "test", purpose: "existing_account", payment: { accountId: "acct_l", livemode: false }, want: no("account_mismatch") },
  // The mirror: a CA studio with a US test account and a CA live account.
  { name: "CA studio, US test + CA live; deployment TEST; servicing", j: CA, rows: MIXED_CA_STUDIO, mode: "test", purpose: "existing_account", want: ok("US") },
  { name: "  ... deployment TEST; new money refuses", j: CA, rows: MIXED_CA_STUDIO, mode: "test", purpose: "new_money", want: no("platform_mismatch") },
  { name: "  ... deployment LIVE; servicing and new money are CA", j: CA, rows: MIXED_CA_STUDIO, mode: "live", purpose: "existing_account", want: ok("CA") },
  { name: "  ... deployment LIVE; new money", j: CA, rows: MIXED_CA_STUDIO, mode: "live", purpose: "new_money", want: ok("CA") },
  // An account in one mode only: the other mode has none, and the first mode's account never answers for it.
  { name: "US studio, CA test account only; deployment LIVE: nothing to service, the jurisdiction decides", j: US, rows: [row("acct_t", false, "CA")], mode: "live", purpose: "existing_account", want: ok("US") },
  { name: "  ... and a payment cannot be serviced in a mode with no account", j: US, rows: [row("acct_t", false, "CA")], mode: "live", purpose: "existing_account", payment: { accountId: "acct_t", livemode: true }, want: no("account_mismatch") },
  { name: "US studio, US live account only; deployment TEST: the live account is not consulted", j: US, rows: [row("acct_l", true, "US")], mode: "test", purpose: "existing_account", want: ok("US") },
  // Codex P2 (deployment gap): an account with NO recorded platform can only have been bound by pre-#1821 code, which only ever used the CA
  // platform, so it is CA-owned whatever the studio's jurisdiction says. The jurisdiction chooses a platform only when NO account is bound.
  { name: "GAP: NULL platform + account in a US-jurisdiction studio services as CA (servicing)", j: US, rows: [row("acct_t", false, null)], mode: "test", purpose: "existing_account", want: ok("CA") },
  { name: "GAP: NULL platform in both modes, US jurisdiction: CA in either mode", j: US, rows: [row("acct_t", false, null), row("acct_l", true, null)], mode: "live", purpose: "existing_account", want: ok("CA") },
  { name: "GAP: NULL platform + a payment on that account services as CA", j: US, rows: [row("acct_t", false, null)], mode: "test", purpose: "existing_account", payment: { accountId: "acct_t", livemode: false }, want: ok("CA") },
  { name: "GAP: NULL platform in a US studio: new money is refused (owner CA, country US)", j: US, rows: [row("acct_t", false, null)], mode: "test", purpose: "new_money", want: no("platform_mismatch") },
  { name: "NULL platform in a CA studio: new money still follows the (agreeing) jurisdiction", j: CA, rows: [row("acct_t", false, null)], mode: "test", purpose: "new_money", want: ok("CA") },
  { name: "NO account bound in this mode: the jurisdiction chooses (US)", j: US, rows: [], mode: "test", purpose: "new_money", want: ok("US") },
  // Another studio's rows never leak in.
  { name: "another studio's CA account does not own this studio", j: US, rows: [row("acct_o", false, "CA", "other")], mode: "test", purpose: "existing_account", want: ok("US") },
  // C1: no mode-less read, not even the missing-jurisdiction fallback.
  { name: "C1: no jurisdiction row, an account in THIS mode: legacy servicing is CA", j: { ok: false, reason: "missing" }, rows: [row("acct_t", false, null)], mode: "test", purpose: "existing_account", want: ok("CA") },
  { name: "C1: no jurisdiction row, an account only in the OTHER mode: refused", j: { ok: false, reason: "missing" }, rows: [row("acct_l", true, null)], mode: "test", purpose: "existing_account", want: no("missing") },
  { name: "C1: no jurisdiction row, a recorded US account in this mode follows the record", j: { ok: false, reason: "missing" }, rows: [row("acct_l", true, "US")], mode: "live", purpose: "existing_account", want: ok("US") },
  { name: "C1: no jurisdiction row never allows new money", j: { ok: false, reason: "missing" }, rows: [row("acct_t", false, "CA")], mode: "test", purpose: "new_money", want: no("missing") },
  // P3: a livemode-null placeholder row has no account and never matches.
  { name: "P3: a livemode-null placeholder row is not a binding", j: US, rows: [row(null, null, null)], mode: "test", purpose: "existing_account", payment: { accountId: "acct_t", livemode: false }, want: no("account_mismatch") },
  { name: "P3: placeholder + a real test account: the real row answers", j: US, rows: [row(null, null, null), row("acct_t", false, "CA")], mode: "test", purpose: "existing_account", want: ok("CA") },
  // C2: a payment with no recorded account is never serviced.
  { name: "C2: a payment with a null account id refuses", j: US, rows: MIXED_US_STUDIO, mode: "test", purpose: "existing_account", payment: { accountId: null, livemode: false }, want: no("account_mismatch") },
  // An unrecorded value outside CA/US is never guessed.
  { name: "a platform value outside CA/US reads as a failure", j: US, rows: [row("acct_t", false, "GB")], mode: "test", purpose: "existing_account", want: no("read_failed") },
];

describe("the matrix: one (studio, mode) row decides, in every purpose", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s", async (_n, c) => {
    h.jurisdiction = c.j;
    h.fake.rows = c.rows;
    expect(await resolveStudioPlatform(S, c.purpose, envFor(c.mode), c.payment)).toEqual(c.want);
  });

  it("every settings read carries the studio AND the deployment's mode, plus the account-present filter (spied on the query)", async () => {
    for (const mode of ["test", "live"] as const) {
      h.fake = newFakeSettings();
      h.fake.rows = MIXED_US_STUDIO;
      await resolveStudioPlatform(S, "existing_account", envFor(mode));
      const settings = h.fake.queries.filter((q) => q.table === "studio_payment_settings");
      expect(settings).toHaveLength(1);
      expect(settings[0].eq).toEqual(expect.arrayContaining([["studio_id", S], ["stripe_livemode", mode === "live"]]));
      expect(settings[0].notNull).toEqual(["stripe_account_id"]);
    }
  });

  it("requireStripeForStudio returns the owning platform's client under the same rule, with a payment identity (the refund path)", async () => {
    h.fake.rows = MIXED_US_STUDIO;
    vi.stubEnv("STRIPE_SECRET_KEY", envFor("test").STRIPE_SECRET_KEY);
    vi.stubEnv("STRIPE_SECRET_KEY_US", envFor("test").STRIPE_SECRET_KEY_US);
    try {
      expect(await requireStripeForStudio(S, "existing_account", { accountId: "acct_t", livemode: false })).toBe(clients.ca);
      await expect(requireStripeForStudio(S, "existing_account", { accountId: "acct_l", livemode: false })).rejects.toMatchObject({ reason: "account_mismatch" });
      expect(h.forCalls).toEqual([]);
      vi.stubEnv("STRIPE_SECRET_KEY", envFor("live").STRIPE_SECRET_KEY);
      vi.stubEnv("STRIPE_SECRET_KEY_US", envFor("live").STRIPE_SECRET_KEY_US);
      expect(await requireStripeForStudio(S, "existing_account", { accountId: "acct_l", livemode: true })).toBe(clients.us);
      await expect(requireStripeForStudio(S, "existing_account", { accountId: "acct_t", livemode: true })).rejects.toBeInstanceOf(StripePlatformUnavailableError);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("failures and mode mismatches refuse closed", () => {
  it("an unreadable binding refuses under every purpose, even with a good jurisdiction and a payment identity", async () => {
    h.fake.error = true;
    for (const purpose of ["existing_account", "new_money"] as const) {
      expect(await resolveStudioPlatform(S, purpose, envFor("test"))).toEqual(no("read_failed"));
      expect(await resolveStudioPlatform(S, purpose, envFor("test"), { accountId: "acct_t", livemode: false })).toEqual(no("read_failed"));
    }
  });
  it("P3: a US key of the OTHER mode than the deployment's refuses, even when the recorded owner is US", async () => {
    h.fake.rows = [row("acct_l", true, "US")];
    const env = { STRIPE_SECRET_KEY: `sk_live_${body("ca")}`, STRIPE_SECRET_KEY_US: `sk_test_${body("us")}` };
    expect(await resolveStudioPlatform(S, "existing_account", env)).toEqual(no("mode_mismatch"));
  });
  it("a recorded US account with no US platform configured refuses and never falls back to CA", async () => {
    h.fake.rows = [row("acct_t", false, "US")];
    expect(await resolveStudioPlatform(S, "existing_account", { STRIPE_SECRET_KEY: envFor("test").STRIPE_SECRET_KEY })).toEqual(no("platform_not_configured"));
  });
});

describe("usWebhookStudioPlatform decides from the route's own row", () => {
  const onUs = <T,>(fn: () => Promise<T>) => runWithWebhookPlatform("US", fn);
  it("recorded US: ok, without reading the jurisdiction", async () => {
    h.jurisdiction = { ok: false, reason: "read_failed" };
    expect(await onUs(() => usWebhookStudioPlatform(S, "US"))).toBe("ok");
  });
  it("recorded CA: a mismatch whatever the studio's country says", async () => {
    h.jurisdiction = US;
    expect(await onUs(() => usWebhookStudioPlatform(S, "CA"))).toBe("mismatch");
  });
  it("GAP: nothing recorded means a pre-#1821 (CA) account: a mismatch on the US route whatever the jurisdiction says, with no jurisdiction read", async () => {
    for (const j of [US, CA, { ok: false, reason: "read_failed" }, { ok: false, reason: "missing" }]) {
      h.jurisdiction = j;
      expect(await onUs(() => usWebhookStudioPlatform(S, null))).toBe("mismatch");
      expect(await onUs(() => usWebhookStudioPlatform(S, undefined))).toBe("mismatch");
    }
  });
  it("a value outside CA/US is never guessed; the CA route does no check at all", async () => {
    expect(await onUs(() => usWebhookStudioPlatform(S, "GB"))).toBe("mismatch");
    expect(await usWebhookStudioPlatform(S, "CA")).toBe("ok");
  });
});

describe("account_mismatch reaches people as its own fixed, truthful sentence", () => {
  const SENTENCE = "This payment was taken with a previous Stripe connection, so it can't be changed here. Contact support.";
  it("the error message is exactly that sentence, with no ids; every other refusal keeps the country sentence", () => {
    const e = new StripePlatformUnavailableError("account_mismatch");
    expect(e.message).toBe(SENTENCE);
    expect(e.message).not.toMatch(/acct_|studio|[0-9a-f]{8}-[0-9a-f]{4}/i);
    expect(e.reason).toBe("account_mismatch");
    for (const reason of ["missing", "invalid", "read_failed", "platform_mismatch", "platform_not_configured"] as const) {
      expect(new StripePlatformUnavailableError(reason).message).toBe("Payments are not available for this studio's payment country yet.");
    }
  });
  it("the resolver's refusal carries it all the way: requireStripeForStudio throws that sentence", async () => {
    h.fake.rows = [row("acct_t", false, "CA")];
    await expect(requireStripeForStudio(S, "existing_account", { accountId: "acct_old", livemode: false })).rejects.toThrow(SENTENCE);
  });
  it("it passes the settings-action allowlist (sanitizeForUser) and the refund surface returns it, from the one shared constant", async () => {
    const { readFileSync } = await import("node:fs");
    const actions = readFileSync("app/(app)/settings/payments/actions.ts", "utf8");
    expect(actions).toMatch(/const SAFE_USER_FACING_MESSAGES[\s\S]*?ACCOUNT_MISMATCH_MESSAGE,\s*\]\);/);
    expect(readFileSync("lib/billing/payment-refund.ts", "utf8")).toMatch(/err\.reason === "account_mismatch"\) \{\s*return \{ ok: false, outcome: "database_error", message: ACCOUNT_MISMATCH_MESSAGE \}/);
    const { ACCOUNT_MISMATCH_MESSAGE } = await import("@/lib/stripe/studio-platform");
    expect(ACCOUNT_MISMATCH_MESSAGE).toBe(SENTENCE);
  });
});
