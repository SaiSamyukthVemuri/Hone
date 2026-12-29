import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import {
  openStripeDashboardAction, refreshStripeStatusAction, startStripeConnectOnboardingAction,
} from "@/app/(app)/settings/payments/actions";

const studio = { id: "studio" };
const origin = "https://example.test";
const account = { id: "acct_test", country: "CA", default_currency: "cad", charges_enabled: true, payouts_enabled: true };
const providerAccounts = new Map<string, string>();
const createKeys: string[] = [];
let fault: "timeout" | "invalid" | "declined" | "server_error" | undefined;
let stampFailed = false;
let lease: { key: string; startedAt: number; createdAt: number } | null;
let attempts: number;
let links: number;
let settings: Record<string, unknown>;
const scope = { p_studio_id: studio.id, p_stripe_livemode: false };

class Redirect extends Error {}
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Redirect(url); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ studio, practitioner: { role: "owner" } }),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false, getAppOrigin: () => origin }));
vi.mock("@/lib/billing/platform-fee-acceptance", () => ({ platformFeeHoldsStripeSetup: async () => null }));
vi.mock("@/lib/stripe/studio-platform", () => ({
  ACCOUNT_MISMATCH_MESSAGE: "Mismatch",
  StripePlatformUnavailableError: class extends Error {},
  resolveStudioPlatform: async () => ({ ok: true, platform: "CA" }),
  stripeForStampedCountry: () => ({ ok: true, platform: "CA", stripe }),
  requireStripeForStudio: async () => stripe,
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => db }));

const stripe = {
  accounts: {
    create: async (params: unknown, options: { idempotencyKey: string }) => {
      expect(params).toMatchObject({ country: "CA", metadata: { hone_studio_id: studio.id } });
      const key = options.idempotencyKey;
      expect(key).toBeTruthy();
      createKeys.push(key);
      if (fault === "declined") throw { type: "StripeCardError", statusCode: 402 };
      if (fault === "invalid") throw { type: "StripeInvalidRequestError", statusCode: 400 };
      if (!providerAccounts.has(key)) providerAccounts.set(key, providerAccounts.size ? "acct_duplicate" : account.id);
      if (fault === "timeout") throw { type: "StripeConnectionError", code: "ETIMEDOUT" };
      if (fault === "server_error") throw { type: "StripeAPIError", statusCode: 503 };
      return { ...account, id: providerAccounts.get(key) };
    },
    retrieve: async (id: string) => {
      expect(id).toBe(account.id);
      return account;
    },
    createLoginLink: async (id: string) => {
      expect(id).toBe(account.id);
      return { url: origin + "/dashboard/" + ++links };
    },
  },
  accountLinks: {
    create: async (params: { account: string }) => {
      expect(params).toMatchObject({ type: "account_onboarding", return_url: origin + "/settings/payments/return" });
      return { url: origin + "/onboard/" + params.account + "/" + ++links };
    },
  },
};

// Model migration 0103's pending claim, five-minute takeover and terminal
// failure. Only an unexpired claim blocks, and only a failed one rotates keys.
const db = {
  from(table: string) {
    const where: Record<string, unknown> = {};
    return {
      select() { return this; },
      eq(key: string, value: unknown) { where[key] = value; return this; },
      async maybeSingle() {
        if (table === "stripe_account_provisioning_attempts") {
          expect(where).toEqual({ id: "attempt", processing_claim_token: "token" });
          if (stampFailed) return { data: null, error: { code: "57014" } };
          return { data: { payment_country: "CA", created_at: new Date(lease!.createdAt).toISOString(),
            processing_started_at: new Date(lease!.startedAt).toISOString() } };
        }
        expect(table).toBe("studio_payment_settings");
        expect(where).toEqual({ studio_id: studio.id, stripe_livemode: false });
        return { data: { ...settings } };
      },
    };
  },
  async rpc(name: string, args: Record<string, unknown>) {
    switch (name) {
      case "create_or_claim_stripe_account_provisioning": {
        expect(args).toEqual(scope);
        if (settings.stripe_account_id) return { data: { already_provisioned: true, out_stripe_account_id: settings.stripe_account_id } };
        if (lease && Date.now() - lease.startedAt < 300_000) return { data: { should_execute_stripe_call: false } };
        lease = { createdAt: lease?.createdAt ?? Date.now(), key: lease?.key ?? "claim-" + ++attempts, startedAt: Date.now() };
        return { data: {
          attempt_id: "attempt", out_processing_claim_token: "token", should_execute_stripe_call: true, out_idempotency_key: lease.key,
        } };
      }
      case "mark_stripe_account_provisioning_failed":
        lease = null;
        return {};
      case "complete_stripe_account_provisioning":
        expect(args).toMatchObject({ p_attempt_id: "attempt", p_claim_token: "token", p_stripe_livemode: false });
        settings.stripe_account_id = args.p_stripe_account_id;
        lease = null;
        return {};
      case "record_stripe_account_jurisdiction":
        expect(args).toMatchObject({ ...scope, p_stripe_account_id: account.id, p_country: "CA", p_default_currency: "cad" });
        return { data: { out_result: "recorded", out_matches: true } };
      case "sync_studio_account_status":
        expect(args).toMatchObject({ ...scope, p_stripe_account_id: account.id, p_status: "enabled" });
        settings.stripe_charges_enabled = args.p_charges_enabled;
        settings.stripe_payouts_enabled = args.p_payouts_enabled;
        if (args.p_onboarding_completed_at) settings.stripe_onboarding_completed_at = args.p_onboarding_completed_at;
        return {};
      default: throw new Error(name);
    }
  },
};

async function redirectOf(action: typeof startStripeConnectOnboardingAction) {
  try {
    return (await action()).error;
  } catch (e) {
    if (e instanceof Redirect) return e.message;
    throw e;
  }
}
const onboard = () => redirectOf(startStripeConnectOnboardingAction);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  stampFailed = false;
  settings = {};
  attempts = links = createKeys.length = 0;
  lease = null;
  fault = undefined;
  providerAccounts.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("6321: concurrent onboarding binds once, refresh preserves completion, dashboard links are fresh", async () => {
  const started = await replayPair(onboard);
  expect(started).toContain(origin + "/onboard/acct_test/1");
  expect(started.some(r => r.includes("another window"))).toBe(true);
  expect(await onboard()).toBe(origin + "/onboard/acct_test/2");
  expect(createKeys).toEqual(["claim-1"]);
  expect(settings.stripe_account_id).toBe(account.id);
  const refreshed = await replayPair(refreshStripeStatusAction);
  expect(refreshed.every(r => r.ok && r.status.status === "enabled")).toBe(true);
  const completed = new Date().toISOString();
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await refreshStripeStatusAction()).toMatchObject({ ok: true });
  expect(settings).toMatchObject({ stripe_charges_enabled: true, stripe_payouts_enabled: true, stripe_onboarding_completed_at: completed });
  const urls = await replayPair(() => redirectOf(openStripeDashboardAction));
  expect(urls.sort()).toEqual([origin + "/dashboard/3", origin + "/dashboard/4"]);
  expect(providerAccounts.size).toBe(1);
});

it.each(["timeout", "server_error"] as const)("6322: recover a lost Connect create response (%s) with the original key", async failure => {
  fault = failure;
  await expect(onboard()).rejects.toThrow("Stripe could not complete");
  expect(providerAccounts.size).toBe(1);
  expect(settings.stripe_account_id).toBeUndefined();
  fault = undefined;
  vi.setSystemTime(Date.now() + 3_600_000);
  await onboard();
  expect(createKeys).toEqual(["claim-1", "claim-1"]);
  expect(providerAccounts.size).toBe(1);
  expect(settings.stripe_account_id).toBe(account.id);
  expect(lease).toBeNull();
});

it.each(["invalid", "declined"] as const)("6323: a definitive rejection (%s) allows a fresh corrected attempt", async failure => {
  fault = failure;
  await expect(onboard()).rejects.toThrow("Stripe could not complete");
  expect(providerAccounts.size).toBe(0);
  expect(lease).toBeNull();
  fault = undefined;
  await onboard();
  expect(createKeys).toEqual(["claim-1", "claim-2"]);
  expect(settings.stripe_account_id).toBe(account.id);
});

it("seed 6324 preserves the original claim after a lost response followed by a database outage", async () => {
  fault = "timeout";
  await expect(onboard()).rejects.toThrow();
  fault = undefined;
  vi.setSystemTime(Date.now() + 3_600_000);
  stampFailed = true;
  await expect(onboard()).rejects.toThrow();
  stampFailed = false;
  vi.setSystemTime(Date.now() + 3_600_000);
  await onboard();
  expect(createKeys).toEqual(["claim-1", "claim-1"]);
  expect(providerAccounts.size).toBe(1);
});

it("seed 6325 stops before another provider create when a pending claim needs operator review", async () => {
  fault = "timeout";
  await expect(onboard()).rejects.toThrow();
  fault = undefined;
  vi.setSystemTime(Date.now() + 25 * 3_600_000);
  await expect(onboard()).rejects.toThrow();
  expect(createKeys).toEqual(["claim-1"]);
  expect(lease?.key).toBe("claim-1");
});
