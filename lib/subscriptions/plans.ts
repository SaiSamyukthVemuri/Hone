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

// Constraint: public pages read only this flag, never the acceptance list.
export function isSelfServeCheckoutEnabled(env: SubscriptionEnv): boolean {
  return env.HONE_SELF_SERVE_CHECKOUT_ENABLED === "true";
}

const ACCEPTANCE_EMAIL =
  /^[a-z0-9._%+-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

// Security: one malformed entry voids the whole acceptance list, so a typo never widens access.
export function parseBillingAcceptanceEmails(raw: string | undefined): ReadonlySet<string> {
  const emails = new Set<string>();
  for (const part of (raw ?? "").split(",")) {
    const email = part.trim().toLowerCase();
    if (email === "") continue;
    if (email.length > 254 || !ACCEPTANCE_EMAIL.test(email)) return new Set();
    emails.add(email);
  }
  return emails;
}

function acceptanceEmails(env: SubscriptionEnv): ReadonlySet<string> {
  // Security: a Vercel deployment other than Production never honours the acceptance list.
  if (env.VERCEL_ENV !== undefined && env.VERCEL_ENV !== "production") return new Set();
  return parseBillingAcceptanceEmails(env.HONE_BILLING_ACCEPTANCE_EMAILS);
}

export function acceptanceListActive(env: SubscriptionEnv): boolean {
  return acceptanceEmails(env).size > 0;
}

export function signupPageOpen(env: SubscriptionEnv): boolean {
  return isSelfServeCheckoutEnabled(env) || acceptanceListActive(env);
}

export function billingRuntimeEnabled(env: SubscriptionEnv): boolean {
  return signupPageOpen(env) || env.HONE_BILLING_RUNTIME_ENABLED === "true";
}

export function checkoutAllowedFor(env: SubscriptionEnv, email: string | null | undefined): boolean {
  if (isSelfServeCheckoutEnabled(env)) return true;
  const normalized = (email ?? "").trim().toLowerCase();
  return normalized !== "" && acceptanceEmails(env).has(normalized);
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
