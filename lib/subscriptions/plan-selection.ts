import {
  PLANS,
  PLAN_KEYS,
  isSelfServeCheckoutEnabled,
  parsePlanKey,
  type PlanKey,
  type SubscriptionEnv,
} from "./plans";

export const SIGNUP_PATH = "/signup";
export const SIGNUP_CHOICE_COOKIE = "hone_signup_choice";

export const SELF_SERVE_PRICING_FOOTNOTE =
  "All prices are in US dollars, plus tax where it applies. Choose a plan, confirm your email address and pay with Stripe. Your studio opens when the payment goes through, and you set it up in a few steps. An account without a plan is free and gives no studio access. For more than three practitioners, write to hello@hone.care.";

export interface PlanChoice {
  readonly plan: PlanKey;
  readonly label: string;
  readonly href: string;
}

const ALL_PLAN_CHOICES: readonly PlanChoice[] = PLAN_KEYS.map((plan) => ({
  plan,
  label: `Choose ${PLANS[plan].label}`,
  href: `${SIGNUP_PATH}?plan=${plan}`,
}));

export function getPlanChoices(env: SubscriptionEnv): readonly PlanChoice[] {
  return isSelfServeCheckoutEnabled(env) ? ALL_PLAN_CHOICES : [];
}

export function signedInBuyerPlanChoices(): readonly PlanChoice[] {
  return ALL_PLAN_CHOICES;
}

export function selectedPlanFromQuery(
  value: string | string[] | undefined,
): PlanKey | null {
  return parsePlanKey(Array.isArray(value) ? value[0] : value);
}
