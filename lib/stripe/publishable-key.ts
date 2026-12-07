import { PLATFORM_ENV, type StripePlatform } from "@/lib/stripe/platform-routing";

export type PublishableKeyResolution =
  | { ok: true; key: string }
  | { ok: false; reason: "missing" | "live_mode_blocked" | "invalid_prefix" };

function isPreviewOrDev(): boolean {
  const env = process.env.VERCEL_ENV;
  return env === "preview" || env === "development";
}

function liveModeExplicitlyEnabled(): boolean {
  return process.env.STRIPE_ALLOW_LIVE_MODE === "true";
}

export function resolveStripePublishableKey(platform: StripePlatform): PublishableKeyResolution {
  const raw = process.env[PLATFORM_ENV[platform].publishableKey];
  if (!raw || raw.length === 0) {
    return { ok: false, reason: "missing" };
  }
  const isTest = raw.startsWith("pk_test_");
  const isLive = raw.startsWith("pk_live_");
  if (!isTest && !isLive) {
    return { ok: false, reason: "invalid_prefix" };
  }
  if (isLive && !liveModeExplicitlyEnabled()) {
    return { ok: false, reason: "live_mode_blocked" };
  }
  if (isLive && isPreviewOrDev()) {
    return { ok: false, reason: "live_mode_blocked" };
  }
  return { ok: true, key: raw };
}

export function isStripePublishableKeyAvailable(platform: StripePlatform): boolean {
  return resolveStripePublishableKey(platform).ok;
}
