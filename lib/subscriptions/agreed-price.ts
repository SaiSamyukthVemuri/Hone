import { PLAN_KEYS, planAmountLabel, planPriceLabel, PLANS, type PlanKey } from "./plans";

export type OfferMonths = 1 | 3 | null;
export type AgreedPrice = { plan: PlanKey; months: OfferMonths; acceptedAt: string };
type Terms = Pick<AgreedPrice, "plan" | "months">;

export const AGREED_CENTS = 100;
const AGREED_LABEL = "$1 USD";
const MONTHS: readonly OfferMonths[] = [1, 3, null];

export const agreedDiscount = (plan: PlanKey): number => PLANS[plan].unitAmount - AGREED_CENTS;

// Constraint: 0633 answers with the same names, and the coupons in Stripe carry them as their ids.
export const agreedCoupon = ({ plan, months }: Terms): string => `hone_1usd_${plan}_${months ? months + "m" : "ongoing"}`;

export const ALL_AGREED: readonly Terms[] = PLAN_KEYS.flatMap((plan) => MONTHS.map((months) => ({ plan, months })));

export const termsOfCoupon = (coupon: string | null | undefined): Terms | null =>
  ALL_AGREED.find((terms) => agreedCoupon(terms) === coupon) ?? null;

export const sameAgreedPrice = (a: Terms | null, b: Terms | null): boolean => (a && agreedCoupon(a)) === (b && agreedCoupon(b));

// Constraint: Hone makes these coupons and no buyer can type one, so the coupon on the invoice is the proof.
export const discountOfCoupon = (plan: PlanKey, coupon: string | null): number =>
  termsOfCoupon(coupon)?.plan === plan ? agreedDiscount(plan) : 0;

export const parseOfferMonths = (value: unknown): OfferMonths | undefined => MONTHS.find((months) => months === (value ?? null));

export function agreedPriceLabel(offer: Terms): string {
  if (offer.months === null) return AGREED_LABEL + "/month";
  const first = offer.months === 1 ? AGREED_LABEL + " for the first month" : `${AGREED_LABEL}/month for ${offer.months} months`;
  return `${first}, then ${planPriceLabel(offer.plan)}`;
}

export function agreedChargeLabel(offer: Terms): string {
  const plan = PLANS[offer.plan].label;
  const every = offer.months === null ? `${AGREED_LABEL} every month for the ${plan} plan`
    : `${AGREED_LABEL} ${offer.months === 1 ? "for the first month" : `every month for the first ${offer.months} months`} of the ${plan} plan, and then ${planAmountLabel(offer.plan)} every month`;
  return `I authorize Hone to charge my card ${every}, plus any tax that applies, until I cancel.`;
}

// Constraint: an offer accepted before the subscription ended belongs to the one that ended.
export function offerForRestart(offer: AgreedPrice | null, plan: PlanKey, canceledAt: string | null | undefined): AgreedPrice | null {
  return offer?.plan === plan && canceledAt && Date.parse(offer.acceptedAt) > Date.parse(canceledAt) ? offer : null;
}
