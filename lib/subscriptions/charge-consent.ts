import { AGREED_CENTS, agreedChargeWords, agreedCoupon, termsOfCoupon, type AgreedPrice } from "./agreed-price";
import { planAmountLabel, PLANS, type PlanKey } from "./plans";
import { COMMERCIAL_AGREEMENT, requireCurrentPolicySaved, type ConsentRows } from "./policy-consent";

// Constraint: new words here need a new version; saved authorizations name the version they were given for.
export const CHARGE_CONSENT_VERSION = "checkout 2026-12-26";
export const OFFER_CONSENT_VERSION = "checkout offer 2026-12-26";
export const PLAN_CHANGE_CONSENT_VERSION = "plan change 2026-12-26";

export const CHARGE_CONSENT_REQUIRED = "Please confirm the monthly charge for your plan.";

const RENEWAL_AND_CANCELLATION =
  "You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.";

export const CHARGE_CONSENT_LABEL =
  "I authorize Hone Care, Inc. to charge the amount shown today and automatically renew my subscription each month at the displayed subscription price plus applicable taxes until I cancel.";

export const PLAN_CHANGE_DETAILS =
  "There is no charge or credit today. Your subscription renews automatically every month, and we charge your card each time, until you cancel. " +
  RENEWAL_AND_CANCELLATION;

type Agreed = Pick<AgreedPrice, "plan" | "months"> | null;

// Constraint: the label says "shown" and "displayed", so this names today, each month, taxes and cancelling.
// Constraint: saved joined in this order, so a page that shows them apart keeps the words and the order.
export function chargeConsentLines(plan: PlanKey, offer: Agreed = null): { today: string; taxes: string; renewal: string; cancel: string } {
  const price = planAmountLabel(plan);
  const { today, renews } = offer ? agreedChargeWords(offer) : { today: price, renews: `and then every month, at ${price} a month` };
  return {
    today: `Today you pay ${today} for the first month of the ${PLANS[plan].label} plan, plus applicable taxes.`,
    taxes: "Stripe shows the taxes and the total before you pay.",
    renewal: `Your subscription renews one month after you pay ${renews} plus applicable taxes, until you cancel.`,
    cancel: RENEWAL_AND_CANCELLATION + (offer ? " The $1 price ends if you change your plan or your subscription ends." : ""),
  };
}

export function chargeConsentDetails(plan: PlanKey, offer: Agreed = null): string {
  return Object.values(chargeConsentLines(plan, offer)).join(" ");
}

export function costsMore(from: PlanKey, to: PlanKey): boolean {
  return PLANS[to].unitAmount > PLANS[from].unitAmount;
}

export function planChangeConsentLabel(from: PlanKey, to: PlanKey, startsOn: string): string {
  const [authorize, card, until] = costsMore(from, to)
    ? ["I authorize", "my card", "I cancel"]
    : ["By confirming, you authorize", "your card", "you cancel"];
  return `${authorize} Hone Care, Inc. to charge ${card} ${planAmountLabel(to)} every month for the ${PLANS[to].label} plan, plus any tax that applies, starting ${startsOn}, until ${until}.`;
}

export function chargeConsentValue(plan: PlanKey, offer: Agreed = null): string {
  if (offer) return OFFER_CONSENT_VERSION + "." + agreedCoupon(offer);
  return CHARGE_CONSENT_VERSION + "." + plan;
}

export function planChangeConsentValue(plan: PlanKey, startsOn: string): string {
  return PLAN_CHANGE_CONSENT_VERSION + "." + plan + "." + startsOn;
}

export function chargeConsentGiven(value: FormDataEntryValue | null, plan: PlanKey, offer: Agreed = null): boolean {
  return value === chargeConsentValue(plan, offer);
}

export function chargeConsentAnswered(value: FormDataEntryValue | null, plan: PlanKey): boolean {
  if (chargeConsentGiven(value, plan)) return true;
  const offer = typeof value === "string" ? termsOfCoupon(value.split(".").at(-1)) : null;
  return offer?.plan === plan && chargeConsentGiven(value, plan, offer);
}

type Answer = { data: unknown; error?: unknown };
type ConsentRpc = { rpc(fn: string, args: Record<string, unknown>): PromiseLike<Answer> };

function charge(plan: PlanKey, version: string, text: string) {
  const { unitAmount, currency } = PLANS[plan];
  return { p_plan: plan, p_price_minor: unitAmount, p_price_currency: currency, p_charge_version: version, p_charge_text: text };
}

function requireSaved({ data, error }: Answer): void {
  if (error || data !== true) throw new Error("consent_not_recorded");
}

export async function recordCheckoutConsents(
  db: ConsentRpc & ConsentRows,
  { attempt, user, restart = null, plan, offer = null }: { attempt: string; user: string; restart?: string | null; plan: PlanKey; offer?: AgreedPrice | null },
): Promise<void> {
  const standard = charge(plan, offer ? OFFER_CONSENT_VERSION : CHARGE_CONSENT_VERSION,
    [COMMERCIAL_AGREEMENT, CHARGE_CONSENT_LABEL, chargeConsentDetails(plan, offer)].join(" "));
  // Constraint: the amount is what recurs without an end. The words name the first months too.
  const terms = offer?.months === null ? { ...standard, p_price_minor: AGREED_CENTS } : standard;
  requireSaved(await db.rpc("record_hone_checkout_consents", { p_attempt: attempt, p_user: user, p_restart: restart, ...terms }));
  await requireCurrentPolicySaved(db, { attempt, user, restart });
}

export async function recordPlanChangeConsent(
  db: ConsentRpc,
  { change, user, from, plan, startsOn }: { change: string; user: string; from: PlanKey; plan: PlanKey; startsOn: string },
): Promise<void> {
  const terms = charge(plan, PLAN_CHANGE_CONSENT_VERSION, planChangeConsentLabel(from, plan, startsOn) + " " + PLAN_CHANGE_DETAILS);
  requireSaved(await db.rpc("record_hone_plan_change_consent", { p_change: change, p_user: user, ...terms }));
}
