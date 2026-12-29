import { CANONICAL_HOST } from "@/lib/marketing/content";
import { botCheckProtects } from "@/lib/auth/bot-check";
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
  return `${practitioners}, ${reception}`;
}

export function planAmountLabel(plan: PlanKey, cents: number = PLANS[plan].unitAmount): string {
  return `$${cents % 100 ? (cents / 100).toFixed(2) : cents / 100} USD`;
}

export function planPriceLabel(plan: PlanKey, cents?: number): string {
  return planAmountLabel(plan, cents) + "/month";
}

export function subscriptionMoney(cents: number, currency = "usd"): string {
  const abs = Math.abs(cents);
  const amount = `${cents < 0 ? "-" : ""}$${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return `${amount} ${currency.toUpperCase()}`;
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

export function keyIsLive(env: SubscriptionEnv): boolean {
  try {
    return billingMode(env) === "live";
  } catch {
    return false;
  }
}

// Security: AUD1878-01, test-mode billing never runs on Hone's production address.
function testBillingAtProductionAddress(env: SubscriptionEnv): boolean {
  return servesCanonicalProductionHost(env) && !keyIsLive(env);
}

// Security: owners get notices only with a live key at the production address; else one test inbox.
export function subscriptionNoticesToOwners(env: SubscriptionEnv): boolean {
  return keyIsLive(env) && servesCanonicalProductionHost(env);
}

const TEST_INBOX = /^[^\s@,;<>]+@resend\.dev$/i;

// Security: test inbox must be @resend.dev or an exact allowlist entry; unset allowlist fails closed.
export function subscriptionTestInboxAllowed(env: SubscriptionEnv, address: string | null | undefined): boolean {
  const a = (address ?? "").trim().toLowerCase();
  if (!a || /[\s,;<>]/.test(a)) return false;
  if (TEST_INBOX.test(a)) return true;
  return (env.HONE_BILLING_TEST_RECIPIENT_ALLOWLIST ?? "").split(",").some((x) => x.trim().toLowerCase() === a);
}

// Security: only this buyer's test purchase gets a Stripe test clock; a live key never does.
export function isSubscriptionTestBuyer(env: SubscriptionEnv, email: string | null | undefined): boolean {
  const inbox = (env.HONE_BILLING_TEST_RECIPIENT ?? "").trim().toLowerCase();
  return !keyIsLive(env) && inbox !== "" && inbox === (email ?? "").trim().toLowerCase() && subscriptionTestInboxAllowed(env, inbox);
}

// Security: Vercel previews use the production database, so none of them ever sells.
function vercelPreview(env: SubscriptionEnv): boolean {
  return env.VERCEL_ENV !== undefined && env.VERCEL_ENV !== "production";
}

function publicSalesSwitchOn(env: SubscriptionEnv): boolean {
  if (env.HONE_SELF_SERVE_CHECKOUT_ENABLED !== "true" || vercelPreview(env)) return false;
  return !testBillingAtProductionAddress(env);
}

// Security: real public sales need the bot check; an invited buyer on the acceptance list does not.
export function isSelfServeCheckoutEnabled(env: SubscriptionEnv): boolean {
  return publicSalesSwitchOn(env) && (!keyIsLive(env) || botCheckProtects(env));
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
  if (vercelPreview(env)) return new Set();
  if (testBillingAtProductionAddress(env)) return new Set();
  return parseBillingAcceptanceEmails(env.HONE_BILLING_ACCEPTANCE_EMAILS);
}

export function acceptanceListActive(env: SubscriptionEnv): boolean {
  return acceptanceEmails(env).size > 0;
}

export function signupPageOpen(env: SubscriptionEnv): boolean {
  return isSelfServeCheckoutEnabled(env) || acceptanceListActive(env);
}

// Constraint: a missing bot check closes sales, never the webhook and jobs of studios that already paid.
export function billingRuntimeEnabled(env: SubscriptionEnv): boolean {
  return publicSalesSwitchOn(env) || acceptanceListActive(env) || env.HONE_BILLING_RUNTIME_ENABLED === "true";
}

// Constraint: without the signing secret every payment event is refused, so a buyer would pay and get no studio.
function canReceivePaymentEvents(env: SubscriptionEnv): boolean {
  return /^whsec_\S+$/.test(env.HONE_BILLING_WEBHOOK_SECRET ?? "");
}

export function restartCheckoutAllowed(env: SubscriptionEnv): boolean {
  return canReceivePaymentEvents(env) && billingRuntimeEnabled(env) && !vercelPreview(env) && !testBillingAtProductionAddress(env);
}

export function checkoutAllowedFor(env: SubscriptionEnv, email: string | null | undefined): boolean {
  if (!canReceivePaymentEvents(env)) return false;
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

export type PlanPrice = { readonly plan: PlanKey; readonly amount: number };

const EARLIER_PRICE = /^(price_[A-Za-z0-9]+):(solo|studio):([1-9]\d{2,6})$/;

// Constraint: a studio keeps its price until Hone moves it, so a price that is no longer sold still renews.
function earlierPrices(env: SubscriptionEnv): ReadonlyMap<string, PlanPrice> {
  const prices = new Map<string, PlanPrice>();
  for (const entry of (env.HONE_STRIPE_EARLIER_PRICES ?? "").split(",")) {
    const [, id, plan, amount] = EARLIER_PRICE.exec(entry.trim()) ?? [];
    if (id) prices.set(id, { plan: plan as PlanKey, amount: Number(amount) });
  }
  return prices;
}

export function planPriceOf(priceId: string, env: SubscriptionEnv): PlanPrice | null {
  for (const plan of PLAN_KEYS) {
    if (resolvePlanPriceId(plan, env) === priceId) return { plan, amount: PLANS[plan].unitAmount };
  }
  return earlierPrices(env).get(priceId) ?? null;
}

export function planForPriceId(
  priceId: string,
  env: SubscriptionEnv,
): PlanKey | null {
  return planPriceOf(priceId, env)?.plan ?? null;
}
