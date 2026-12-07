import {
  PLANS,
  PLAN_KEYS,
  isSelfServeCheckoutEnabled,
  parsePlanKey,
  type PlanKey,
  type SubscriptionEnv,
} from "./plans";

export const SIGNUP_PATH = "/signup";

export const SELF_SERVE_PRICING_FOOTNOTE =
  "Prices are in US dollars (USD). Choose a plan to create your account. Creating an account is free and gives no studio access; studio access starts only once your plan is confirmed. Larger studios and existing customers use guided onboarding.";

export interface PlanChoice {
  readonly plan: PlanKey;
  readonly label: string;
  readonly href: string;
}

export function getPlanChoices(env: SubscriptionEnv): readonly PlanChoice[] {
  if (!isSelfServeCheckoutEnabled(env)) return [];
  return PLAN_KEYS.map((plan) => ({
    plan,
    label: `Choose ${PLANS[plan].label}`,
    href: `${SIGNUP_PATH}?plan=${plan}`,
  }));
}

export function selectedPlanFromQuery(
  value: string | string[] | undefined,
): PlanKey | null {
  return parsePlanKey(Array.isArray(value) ? value[0] : value);
}
