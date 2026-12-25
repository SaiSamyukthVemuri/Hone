import { PLANS, planPriceLabel, subscriptionMoney } from "@/lib/subscriptions/plans";
import { addDays } from "@/lib/booking/tz";
import { RECORDS_KEPT } from "@/lib/subscriptions/lock-message";
import { GRACE_DAYS, isPaid, type Offer } from "./offer";

// Constraint: raise this with every change to the words below. Each agreement stores its own.
export const STATEMENT_VERSION = "2026-12-25.2";
export const HONE_CONTACT = "hello@hone.care";
const CLOSE_CONTACT = "privacy@hone.care";

export type Statement = { headline: string; rows: { label: string; value: string }[]; sentences: string[] };

export function longDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

const people = (n: number, one: string) => `${n === 0 ? "No" : n} ${n === 1 ? one : one + "s"}`;
export function teamLabel(offer: Pick<Offer, "practitioners" | "receptionists">): string {
  return `${offer.practitioners > 1 ? "Up to " : ""}${people(offer.practitioners, "practitioner")}, ${people(offer.receptionists, "receptionist").toLowerCase()}`;
}

export const FREE_LABEL = {
  complimentary: "Complimentary, with no end date",
  grandfathered: "Free, as in your earlier arrangement with Hone",
  internal: "Internal or demonstration studio, free",
} as const;

// Constraint: new has not joined, current uses Hone without paying, and subscriber already pays by card.
export type OfferReader = "new" | "current" | "subscriber";

// Constraint: the fee on client payments as it is for this studio now. The words follow section 8 of the Terms.
export type ClientFee = "after_acceptance" | "running" | "exempt";
const CLIENT_FEE: Record<ClientFee, string> = {
  after_acceptance: "Hone's platform fee of 0.5% on eligible client payments starts for your studio only after its owner accepts it in Hone and Hone switches it on. Until then, Hone does not charge your studio this fee.",
  running: "Your studio also pays Hone's platform fee of 0.5% on eligible client payments, which its owner accepted. This offer does not change that fee.",
  exempt: "Your studio is exempt from Hone's platform fee of 0.5%. It neither accepts nor pays the fee, and can still take card payments.",
};
const clientPayments = (fee: ClientFee) => `If your studio takes card payments from its own clients, Stripe's processing fees apply. ${CLIENT_FEE[fee]}`;
const CLOSING = `To close your account, email ${CLOSE_CONTACT}. Export your records first. After closing, you have 30 days to ask for a copy.`;
const ORDINAL = { 1: "second", 3: "fourth" } as const;

function paidStatement(offer: Offer, reader: OfferReader, fee: ClientFee): Statement {
  const plan = PLANS[offer.plan];
  const list = planPriceLabel(offer.plan).replace("/month", " per month");
  const dollar = offer.arrangement === "one_dollar";
  const span = offer.months ? people(offer.months, "month") : null;
  const price = dollar ? "$1 USD per month" : list;
  const tax = ", plus any tax that applies";
  const subscriber = reader === "subscriber";
  const later = span && offer.months ? { label: "Price after that", value: `${list}${tax}, from the ${ORDINAL[offer.months]} payment, ${span} after the first` } : null;
  return {
    headline: `${plan.label} costs ${price}${span ? ` for ${span}, then ${list}` : ""}${tax}.`,
    rows: [
      { label: "Plan", value: plan.label },
      { label: "Team", value: teamLabel(offer) },
      { label: "Price", value: `${price}${span ? ` for ${span}` : ""}${tax}` },
      ...(later ? [later] : []),
      { label: "Due today", value: subscriber ? "Nothing. You pay this price at your next renewal." : `${dollar ? "$1.00 USD" : subscriptionMoney(plan.unitAmount)}${tax}, when you add your card` },
      { label: "Payment method", value: subscriber ? "The card you use for Hone now" : "Card, through Stripe" },
      { label: "First billing date", value: subscriber ? "Your next renewal date" : "The day you add your card" },
      { label: "Renewal", value: "Every month until you cancel" },
      { label: "Tax", value: subscriber ? "Any tax that applies is added as today" : "Any tax that applies is shown and added at checkout" },
    ],
    sentences: [
      subscriber ? "Accepting changes only the price of the subscription you have. Your plan, team and renewal day stay the same."
        : "Accepting does not charge you. Next, you add a card through Stripe, which shows the price, the tax and the date of the next payment before you pay.",
      ...(reader === "new" ? ["New bookings and new charts open when the first payment goes through."] : []),
      ...(reader === "current" ? [`You have ${GRACE_DAYS} days after accepting to pay. After that, new bookings and new charts pause until you do. ${RECORDS_KEPT}`] : []),
      ...(span ? [`By accepting, you agree that the price becomes ${list} after ${span}. You can cancel before that.`] : []),
      ...(dollar ? ["The $1 price is for this plan. If you change to another plan, it ends and you pay the standard price of the new plan."] : []),
      "You can cancel at any time in Settings, Subscription, and keep full access until the end of the month you paid for.",
      clientPayments(fee),
      CLOSING,
    ],
  };
}

// Constraint: planPage says whether owners can choose a plan in Settings. The words name that page only then.
export function buildStatement(offer: Offer, planPage: boolean, reader: OfferReader = "new", fee: ClientFee = "after_acceptance"): Statement {
  if (isPaid(offer.arrangement)) return paidStatement(offer, reader, fee);
  const plan = PLANS[offer.plan];
  const until = offer.arrangement === "free_until" && offer.freeThrough ? offer.freeThrough : null;
  const price = planPriceLabel(offer.plan).replace("/month", " per month");
  const rows = [
    { label: "Plan", value: plan.label },
    { label: "Team", value: teamLabel(offer) },
    { label: "Arrangement", value: offer.arrangement === "free_until" ? `Free through ${longDate(until!)}` : FREE_LABEL[offer.arrangement as keyof typeof FREE_LABEL] },
    { label: "Due today", value: subscriptionMoney(0) },
    until ? { label: "Standard price", value: `${price}, before tax. Not charged while your studio is free.` } : { label: "Price", value: "Free" },
    { label: "Payment method", value: "Not needed" },
    { label: "First billing date", value: until ? "None set. A paid plan starts only if you agree to one." : "None" },
    { label: "Renewal", value: until ? "Does not renew by itself" : "Nothing to renew" },
    { label: "Tax", value: "None, because nothing is charged" },
  ];
  const closing = `There is no subscription to cancel. ${CLOSING}`;
  if (!until) {
    return {
      headline: "No subscription payment or payment method is required.",
      rows,
      sentences: [
        "Hone will not ask for a card and will not charge you for this plan.",
        "Hone will not change it to a paid subscription unless you expressly agree to the subscription and its billing terms. If Hone ever ends this arrangement, you get at least 90 days' written notice first.",
        clientPayments(fee),
        closing,
      ],
    };
  }
  return {
    headline: `Your studio is free through ${longDate(until)}. No payment or payment method is required.`,
    rows,
    sentences: [
      "Hone will not charge you when the free time ends. A paid subscription starts only if you expressly agree to it and its billing terms.",
      `To continue after ${longDate(until)}, ${planPage ? "choose a plan in Settings, Subscription, or " : ""}write to ${HONE_CONTACT}.`,
      `If nothing is agreed, you have ${GRACE_DAYS} more days, through ${longDate(addDays(until, GRACE_DAYS))}. After that, new bookings and new charts pause. ${RECORDS_KEPT} Nothing is deleted.`,
      clientPayments(fee),
      closing,
    ],
  };
}

export function readStatement(raw: unknown): Statement | null {
  if (!raw || typeof raw !== "object") return null;
  const { headline, rows, sentences } = raw as Record<string, unknown>;
  if (typeof headline !== "string" || !Array.isArray(rows) || !Array.isArray(sentences)) return null;
  if (!rows.every((r) => r && typeof r.label === "string" && typeof r.value === "string") || !sentences.every((s) => typeof s === "string")) return null;
  return { headline, rows: rows.map(({ label, value }) => ({ label, value })), sentences };
}

export function agreementTerms(offer: Offer, planPage: boolean, reader: OfferReader = "new", fee: ClientFee = "after_acceptance") {
  return {
    plan: offer.plan,
    practitioner_limit: offer.practitioners,
    receptionist_limit: offer.receptionists,
    arrangement: offer.arrangement,
    free_through: offer.freeThrough,
    offer_months: offer.months ?? null,
    grace_days: isPaid(offer.arrangement) && reader === "new" ? 0 : GRACE_DAYS,
    list_price_minor: PLANS[offer.plan].unitAmount,
    statement: buildStatement(offer, planPage, reader, fee),
    text_version: STATEMENT_VERSION,
  };
}
