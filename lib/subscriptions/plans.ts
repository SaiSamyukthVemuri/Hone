import { CANONICAL_HOST } from "@/lib/marketing/content";
import { billingMode } from "./billing-mode";

export type PlanKey = "solo" | "studio";

export type SubscriptionEnv = Readonly<Record<string, string | undefined>>;

export interface PlanDefinition {
  readonly key: PlanKey;
  readonly label: string;
  readonly unitAmount: number;
  readonly currency: "usd";
  readonly interval: "month";
  readonly practitionerLimit: number;
  readonly receptionistLimit: number;
  readonly priceEnvName: "HONE_STRIPE_PRICE_SOLO" | "HONE_STRIPE_PRICE_STUDIO";
}

export const PLANS: Readonly<Record<PlanKey, PlanDefinition>> = {
  solo: {
    key: "solo",
    label: "Solo",
    unitAmount: 4900,
    currency: "usd",
    interval: "month",
    practitionerLimit: 1,
    receptionistLimit: 0,
    priceEnvName: "HONE_STRIPE_PRICE_SOLO",
  },
  studio: {
    key: "studio",
    label: "Studio",
    unitAmount: 9900,
    currency: "usd",
    interval: "month",
    practitionerLimit: 3,
    receptionistLimit: 1,
    priceEnvName: "HONE_STRIPE_PRICE_STUDIO",
  },
};

export function teamAllowance(plan: PlanKey): string {
  const { practitionerLimit, receptionistLimit } = PLANS[plan];
  const practitioners =
    practitionerLimit === 1
      ? "1 practitioner"
      : `Up to ${practitionerLimit} practitioners`;
  const reception =
    receptionistLimit === 0
      ? "no receptionist"
      : `${receptionistLimit} receptionist`;
  return `${practitioners} · ${reception}`;
}

export const PLAN_KEYS: readonly PlanKey[] = ["solo", "studio"];

const PRICE_ID_SHAPE = /^price_[A-Za-z0-9]+$/;

const CANONICAL_HOSTNAME = new URL(CANONICAL_HOST).hostname;

function hostnameOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.toLowerCase();
    return host.replace(/\.+$/, "").replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

function servesCanonicalProductionHost(env: SubscriptionEnv): boolean {
  const appHost = hostnameOf(env.NEXT_PUBLIC_APP_ORIGIN);
  const projectHost = hostnameOf(env.VERCEL_PROJECT_PRODUCTION_URL);
  if (appHost === CANONICAL_HOSTNAME) return true;
  if (projectHost === CANONICAL_HOSTNAME && env.VERCEL_ENV !== "preview") return true;
  return Boolean(env.VERCEL) && appHost === null && projectHost === null;
}

function keyIsLive(env: SubscriptionEnv): boolean {
  try {
    return billingMode(env) === "live";
  } catch {
    return false;
  }
}

export function isSelfServeCheckoutEnabled(env: SubscriptionEnv): boolean {
  if (env.HONE_SELF_SERVE_CHECKOUT_ENABLED !== "true") return false;
  // Security: AUD1878-01, test-mode billing never runs on Hone's production address.
  if (servesCanonicalProductionHost(env) && !keyIsLive(env)) return false;
  return true;
}

export function parsePlanKey(value: unknown): PlanKey | null {
  return value === "solo" || value === "studio" ? value : null;
}

export function resolvePlanPriceId(
  plan: PlanKey,
  env: SubscriptionEnv,
): string | null {
  const raw = env[PLANS[plan].priceEnvName];
  return raw !== undefined && PRICE_ID_SHAPE.test(raw) ? raw : null;
}

export function planForPriceId(
  priceId: string,
  env: SubscriptionEnv,
): PlanKey | null {
  for (const key of PLAN_KEYS) {
    if (resolvePlanPriceId(key, env) === priceId) return key;
  }
  return null;
}
