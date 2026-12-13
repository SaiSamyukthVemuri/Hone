import Stripe from "stripe";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { isDeployedRuntime, isE2eFakeStripeEnabled } from "@/lib/stripe/e2e-fake-guard";
import { PLATFORM_ENV, secretKeyFor, type StripePlatform } from "@/lib/stripe/platform-routing";
import { parseStripeSecretKey, stripeSecretKeyBody } from "@/lib/stripe/key-shape";

const STRIPE_API_VERSION = "2026-04-22.dahlia" as const;

const cached: Partial<Record<StripePlatform, Stripe>> = {};

// Security: centralised so nothing can bypass the live-mode gate by calling new Stripe() directly.
export function assertStripeKeyAllowed(raw: string): void {
  const shape = parseStripeSecretKey(raw);
  const isTestKey = shape?.mode === "test";
  const isLiveKey = shape?.mode === "live";

  if (!isTestKey && !isLiveKey) {
    throw new Error("Invalid Stripe secret key format.");
  }

  if (
    isLiveKey &&
    (process.env.KAPPA_OWNER_ACCEPTANCE === "true" || process.env.STRIPE_ALLOW_LIVE_MODE !== "true")
  ) {
    throw new Error(
      "Stripe live mode is disabled for Phase 1. " +
        "Set STRIPE_ALLOW_LIVE_MODE=true behind a separate review before using sk_live_.",
    );
  }

  const vercelEnv = process.env.VERCEL_ENV;
  if ((vercelEnv === "preview" || vercelEnv === "development") && !isTestKey) {
    throw new Error(
      `Stripe ${vercelEnv} deployments must use sk_test_. ` +
        "Live keys are not permitted outside Production.",
    );
  }
}

export function isPlaceholderStripeKey(raw: string): boolean {
  const body = stripeSecretKeyBody(raw);
  if (body.length < 24) return true;
  return /^(dummy|fake|placeholder|anything|your[_-]|example|changeme|test)/i.test(body);
}

function readSecretOrThrow(platform: StripePlatform): string {
  const raw = secretKeyFor(platform, process.env);
  if (!raw || raw.length === 0) {
    throw new Error(
      `${PLATFORM_ENV[platform].secretKey} is not set. Required for Stripe Phase 1 onboarding.`,
    );
  }
  assertStripeKeyAllowed(raw);
  if (!isDeployedRuntime(process.env) && isPlaceholderStripeKey(raw) && !isE2eFakeStripeEnabled(process.env)) {
    throw new Error(
      "STRIPE_SECRET_KEY is a placeholder and the fake Stripe processor is off, so no request to Stripe is made. " +
        "Export HONE_E2E_FAKE_STRIPE=1 and HONE_E2E_RUN_ID for a local run, or use a real sk_test_ key on purpose.",
    );
  }
  return raw;
}

export function getStripe(): Stripe {
  const stripe = getStripeFor("CA");
  return stripe;
}

export function getStripeFor(platform: StripePlatform): Stripe {
  const hit = cached[platform];
  if (hit) return hit;
  const secret = readSecretOrThrow(platform);
  let appOrigin: string | undefined;
  try {
    appOrigin = getRequiredAppOrigin();
  } catch {
    appOrigin = undefined;
  }
  const appInfo: Stripe.AppInfo = appOrigin
    ? { name: "Hone", url: appOrigin }
    : { name: "Hone" };
  const client = new Stripe(secret, {
    apiVersion: STRIPE_API_VERSION,
    typescript: true,
    appInfo,
  });
  cached[platform] = client;
  return client;
}

export { STRIPE_API_VERSION };

export function inferStripeLivemode(): boolean {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  return parseStripeSecretKey(key)?.mode === "live";
}

export { getRequiredAppOrigin as getAppOrigin } from "@/lib/app-origin";
