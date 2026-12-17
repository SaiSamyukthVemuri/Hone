import { parseJurisdiction, type PaymentCountry } from "@/lib/billing/payment-jurisdiction";
import { parseStripeSecretKey } from "@/lib/stripe/key-shape";

export type StripePlatform = PaymentCountry;

export const PLATFORM_ENV = {
  CA: {
    secretKey: "STRIPE_SECRET_KEY",
    webhookSecret: "STRIPE_WEBHOOK_SECRET",
    publishableKey: "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  },
  US: {
    secretKey: "STRIPE_SECRET_KEY_US",
    webhookSecret: "STRIPE_WEBHOOK_SECRET_US",
    publishableKey: "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY_US",
  },
} as const satisfies Record<StripePlatform, { secretKey: string; webhookSecret: string; publishableKey: string }>;

export type PlatformRefusal =
  | "jurisdiction_unverified"
  | "platform_not_configured"
  | "invalid_key"
  | "platform_keys_identical"
  | "mode_mismatch";

export type PlatformRoute = { ok: true; platform: StripePlatform } | { ok: false; reason: PlatformRefusal };

type Env = Readonly<Record<string, string | undefined>>;

function modeOf(key: string): "test" | "live" | null {
  return parseStripeSecretKey(key)?.mode ?? null;
}

export function deploymentMode(env: Env): "test" | "live" {
  return modeOf(env[PLATFORM_ENV.CA.secretKey] ?? "") === "live" ? "live" : "test";
}

export function routeStripePlatform(pair: { country: unknown; currency: unknown }, env: Env): PlatformRoute {
  const j = parseJurisdiction({ payment_country: pair.country, payment_currency: pair.currency });
  if (!j) return { ok: false, reason: "jurisdiction_unverified" };
  if (j.country === "CA") return { ok: true, platform: "CA" };

  const key = env[PLATFORM_ENV.US.secretKey];
  if (!key) return { ok: false, reason: "platform_not_configured" };
  const mode = modeOf(key);
  if (mode === null) return { ok: false, reason: "invalid_key" };
  const caKey = env[PLATFORM_ENV.CA.secretKey];
  if (caKey && caKey === key) return { ok: false, reason: "platform_keys_identical" };
  if (mode !== deploymentMode(env)) return { ok: false, reason: "mode_mismatch" };
  return { ok: true, platform: "US" };
}

export function secretKeyFor(platform: StripePlatform, env: Env): string | undefined {
  return env[PLATFORM_ENV[platform].secretKey];
}
