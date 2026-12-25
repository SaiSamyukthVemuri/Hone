import { planAmountLabel, PLANS, type PlanKey } from "./plans";
import { requireCurrentPolicySaved, type ConsentRows } from "./policy-consent";

// Constraint: new words here need a new version; saved authorizations name the version they were given for.
export const CHARGE_CONSENT_VERSION = "checkout 2026-12-24";
export const PLAN_CHANGE_CONSENT_VERSION = "plan change 2026-12-24";

export const CHARGE_CONSENT_REQUIRED = "Please confirm the monthly charge for your plan.";

const RENEWAL_AND_CANCELLATION =
  "You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.";

export const CHARGE_CONSENT_DETAILS =
  "Any tax that applies is added at checkout. Your subscription renews automatically every month, and we charge your card each time, until you cancel. " +
  RENEWAL_AND_CANCELLATION;

export const PLAN_CHANGE_DETAILS =
  "There is no charge or credit today. Your subscription renews automatically every month, and we charge your card each time, until you cancel. " +
  RENEWAL_AND_CANCELLATION;

export function chargeConsentLabel(plan: PlanKey): string {
  return `I authorize Hone to charge my card ${planAmountLabel(plan)} every month for the ${PLANS[plan].label} plan, plus any tax that applies, until I cancel.`;
}

export function costsMore(from: PlanKey, to: PlanKey): boolean {
  return PLANS[to].unitAmount > PLANS[from].unitAmount;
}

export function planChangeConsentLabel(from: PlanKey, to: PlanKey, startsOn: string): string {
  const [authorize, card, until] = costsMore(from, to)
    ? ["I authorize", "my card", "I cancel"]
    : ["By confirming, you authorize", "your card", "you cancel"];
  return `${authorize} Hone to charge ${card} ${planAmountLabel(to)} every month for the ${PLANS[to].label} plan, plus any tax that applies, starting ${startsOn}, until ${until}.`;
}

export function chargeConsentValue(plan: PlanKey): string {
  return CHARGE_CONSENT_VERSION + "." + plan;
}

export function planChangeConsentValue(plan: PlanKey, startsOn: string): string {
  return PLAN_CHANGE_CONSENT_VERSION + "." + plan + "." + startsOn;
}

export function chargeConsentGiven(value: FormDataEntryValue | null, plan: PlanKey): boolean {
  return value === chargeConsentValue(plan);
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
  { attempt, user, restart = null, plan }: { attempt: string; user: string; restart?: string | null; plan: PlanKey },
): Promise<void> {
  const terms = charge(plan, CHARGE_CONSENT_VERSION, chargeConsentLabel(plan) + " " + CHARGE_CONSENT_DETAILS);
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
