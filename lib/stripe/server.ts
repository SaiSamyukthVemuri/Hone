// Server-only Stripe client + key-mode enforcement.
//
// Mode rule: Stripe LIVE mode requires an explicit opt-in
// (`STRIPE_ALLOW_LIVE_MODE === "true"`) alongside a live key.
// Production has been flipped live via the supervised operator process
// (docs/16 §17.15); environments without the opt-in stay test-mode.
//
// Key acceptance matrix. "test key" is sk_test_ or rk_test_ (standard or
// restricted); "live key" is sk_live_ or rk_live_. A restricted key gets
// exactly the gates of the standard key of the same mode; the shape is
// read only by parseStripeSecretKey() in lib/stripe/key-shape.ts.
//
//   VERCEL_ENV         | key        | STRIPE_ALLOW_LIVE_MODE | accepted
//   -----------------  | --------   | --------------------- | --------
//   production         | test key   | (any)                 |  yes
//   production         | live key   | "true"                |  yes
//   production         | live key   | (anything else)       |  NO
//   preview/development| test key   | (any)                 |  yes
//   preview/development| live key   | (any)                 |  NO  (Preview/Dev cannot use live)
//   (no vercel env)    | test key   | (any)                 |  yes
//   (no vercel env)    | live key   | "true"                |  yes  (e.g. live-staging server)
//   (no vercel env)    | live key   | (anything else)       |  NO
//
// Other rules:
//   * STRIPE_SECRET_KEY is read at first use and never logged.
//   * Pinned API version `2026-04-22.dahlia`. Bumping it later must
//     be a deliberate code change.
//   * Client-side Stripe.js is used only in the card-on-file portal flow
//     (PortalPaymentMethodForm confirmSetup, PR #135), which loads its own
//     publishable key via lib/stripe/publishable-key.ts. This server module
//     never needs the publishable key; it uses the secret key only.

import Stripe from "stripe";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { isDeployedRuntime, isE2eFakeStripeEnabled } from "@/lib/stripe/e2e-fake-guard";
import { PLATFORM_ENV, secretKeyFor, type StripePlatform } from "@/lib/stripe/platform-routing";
import { parseStripeSecretKey, stripeSecretKeyBody } from "@/lib/stripe/key-shape";

const STRIPE_API_VERSION = "2026-04-22.dahlia" as const;

// One client per platform account. The CA entry is the existing singleton; a US client is built only on a deliberate getStripeFor("US").
const cached: Partial<Record<StripePlatform, Stripe>> = {};

/**
 * Throw if the supplied STRIPE_SECRET_KEY is not allowed in the
 * current environment. Centralized so a future change cannot bypass
 * the live-mode gate by reaching directly into `new Stripe(...)`.
 *
 * @internal Exported for unit-test usage only.
 */
export function assertStripeKeyAllowed(raw: string): void {
  const shape = parseStripeSecretKey(raw);
  const isTestKey = shape?.mode === "test";
  const isLiveKey = shape?.mode === "live";

  if (!isTestKey && !isLiveKey) {
    throw new Error("Invalid Stripe secret key format.");
  }

  if (isLiveKey && process.env.STRIPE_ALLOW_LIVE_MODE !== "true") {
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

/**
 * A key that is a harness placeholder, not a Stripe key: the e2e harness and CI use `sk_test_dummy`. Real Stripe secret keys (sk_ or rk_)
 * are long (about 100 characters after the prefix); a short body, or one that reads as a placeholder word, is not one.
 * Used ONLY to stop a local or test run that forgot to switch the fake processor on from sending real requests to Stripe.
 *
 * @internal Exported for unit-test usage only.
 */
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
  // A placeholder key with the fake processor OFF would only produce real, always-refused requests to api.stripe.com
  // (a local run that forgot to export the fake flag did exactly that). Refuse to build a network client for it.
  // Local and CI runs only: never on a deployed runtime (Vercel and the other hosted markers the fake guard refuses on), so a
  // real key whose random body happens to read like a placeholder can never take a production Stripe call down.
  if (!isDeployedRuntime(process.env) && isPlaceholderStripeKey(raw) && !isE2eFakeStripeEnabled(process.env)) {
    throw new Error(
      "STRIPE_SECRET_KEY is a placeholder and the fake Stripe processor is off, so no request to Stripe is made. " +
        "Export HONE_E2E_FAKE_STRIPE=1 and HONE_E2E_RUN_ID for a local run, or use a real sk_test_ key on purpose.",
    );
  }
  return raw;
}

/**
 * Returns a singleton Stripe client. Server-only.
 *
 * Pinned to API version 2026-04-22.dahlia. To upgrade, change the
 * literal above AND verify the new version's webhook + accountLinks
 * + accounts.retrieve responses still match this codebase's
 * expectations. Do not bump silently.
 */
export function getStripe(): Stripe {
  const stripe = getStripeFor("CA");
  return stripe;
}

/**
 * The Stripe client of ONE platform account. getStripe() is exactly getStripeFor("CA"): the Canadian binding, unchanged. The platform
 * comes from routeStripePlatform() over the studio's verified payment country and currency; it is never defaulted by a caller.
 */
export function getStripeFor(platform: StripePlatform): Stripe {
  const hit = cached[platform];
  if (hit) return hit;
  const secret = readSecretOrThrow(platform);
  // appInfo.url is informational (sent in User-Agent). We never want
  // to silently send "https://hone.care" from a Preview/Dev/misconfigured
  // production deployment: that would mis-attribute the origin in
  // Stripe's logs. We therefore call getAppOrigin() and OMIT
  // appInfo.url if it cannot be resolved without falling back.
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

/**
 * Whether the current process is configured against Stripe live mode.
 * Used to set the `stripe_livemode` column on payment-settings /
 * provisioning-attempt / events rows.
 */
export function inferStripeLivemode(): boolean {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  return parseStripeSecretKey(key)?.mode === "live";
}

// ---------------------------------------------------------------------------
// App-origin resolution
// ---------------------------------------------------------------------------
//
// Used to build Stripe `return_url` / `refresh_url` and the Stripe SDK
// appInfo.url. The resolution logic now lives in lib/app-origin.ts so
// every link-generation call site (portal magic links, manage/cancel/
// reschedule links, intake links, cron reminders, Stripe return URLs)
// shares one source of truth. This wrapper is preserved so existing
// `import { getAppOrigin } from "@/lib/stripe/server"` callers keep
// working; new callers should import `getRequiredAppOrigin` directly.
// ---------------------------------------------------------------------------
export { getRequiredAppOrigin as getAppOrigin } from "@/lib/app-origin";
