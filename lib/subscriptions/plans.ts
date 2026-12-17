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

export function planPriceLabel(plan: PlanKey): string {
  return `$${PLANS[plan].unitAmount / 100} USD/month`;
}

export function subscriptionMoney(cents: number, currency = "usd"): string {
  const abs = Math.abs(cents);
  const amount = `${cents < 0 ? "-" : ""}$${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return `${amount} ${currency.toUpperCase()}`;
}

export const PLAN_KEYS: readonly PlanKey[] = ["solo", "studio"];

const PRICE_ID_SHAPE = /^price_[A-Za-z0-9]+$/;

export function isSelfServeCheckoutEnabled(env: SubscriptionEnv): boolean {
  return env.HONE_SELF_SERVE_CHECKOUT_ENABLED === "true";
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
