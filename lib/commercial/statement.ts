import { PLANS, planPriceLabel, subscriptionMoney } from "@/lib/subscriptions/plans";
import { addDays } from "@/lib/booking/tz";
import { RECORDS_KEPT } from "@/lib/subscriptions/lock-message";
import { GRACE_DAYS, type Offer } from "./offer";

// Constraint: raise this with every change to the words below. Each agreement stores its own.
export const STATEMENT_VERSION = "2026-12-24.2";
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

const FREE_LABEL = {
  complimentary: "Complimentary, with no end date",
  grandfathered: "Free, as in your earlier arrangement with Hone",
  internal: "Internal or demonstration studio, free",
} as const;

// Constraint: planPage says whether owners can choose a plan in Settings. The words name that page only then.
export function buildStatement(offer: Offer, planPage: boolean): Statement {
  const plan = PLANS[offer.plan];
  const until = offer.arrangement === "free_until" && offer.freeThrough ? offer.freeThrough : null;
  const price = planPriceLabel(offer.plan).replace("/month", " per month");
  const rows = [
    { label: "Plan", value: plan.label },
    { label: "Team", value: teamLabel(offer) },
    { label: "Arrangement", value: offer.arrangement === "free_until" ? `Free through ${longDate(until!)}` : FREE_LABEL[offer.arrangement] },
    { label: "Due today", value: subscriptionMoney(0) },
    until ? { label: "Standard price", value: `${price}, before tax. Not charged while your studio is free.` } : { label: "Price", value: "Free" },
    { label: "Payment method", value: "Not needed" },
    { label: "First billing date", value: until ? "None set. A paid plan starts only if you agree to one." : "None" },
    { label: "Renewal", value: until ? "Does not renew by itself" : "Nothing to renew" },
    { label: "Tax", value: "None, because nothing is charged" },
  ];
  const clientPayments = "If your studio takes card payments from its own clients, Stripe's processing fees apply. Hone takes no fee on them today. Hone's fee of 0.5% can start only after you accept it in Hone.";
  const closing = `There is no subscription to cancel. To close your account, email ${CLOSE_CONTACT}. Export your records first. After closing, you have 30 days to ask for a copy.`;
  if (!until) {
    return {
      headline: "No subscription payment or payment method is required.",
      rows,
      sentences: [
        "Hone will not ask for a card and will not charge you for this plan.",
        "Hone will not change it to a paid subscription unless you expressly agree to the subscription and its billing terms. If Hone ever ends this arrangement, you get at least 90 days' written notice first.",
        clientPayments,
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
      clientPayments,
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

export function agreementTerms(offer: Offer, planPage: boolean) {
  return {
    plan: offer.plan,
    practitioner_limit: offer.practitioners,
    receptionist_limit: offer.receptionists,
    arrangement: offer.arrangement,
    free_through: offer.freeThrough,
    grace_days: GRACE_DAYS,
    list_price_minor: PLANS[offer.plan].unitAmount,
    statement: buildStatement(offer, planPage),
    text_version: STATEMENT_VERSION,
  };
}
