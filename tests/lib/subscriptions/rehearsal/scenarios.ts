// The rehearsal's scenario table. One row is one story an owner can live through; every row runs for both plans and for
// every way Stripe can deliver its events. docs/billing/SUBSCRIPTION-REHEARSAL.md prints this table and a test keeps the two equal.

export type Step =
  | "signs up and pays"
  | "presses Pay twice, returns, and pays"
  | "renews"
  | "renewal is declined"
  | "is declined again"
  | "seven days pass"
  | "card is fixed"
  | "changes plan"
  | "cancels"
  | "undoes the cancellation"
  | "paid period ends"
  | "Stripe gives up"
  | "gets a month of credit"
  | "gets $10 of credit"
  | "comes back and pays";

/** Steps the owner takes inside Hone. Stripe's waiting events have always arrived by then. */
export const OWNER_STEPS: ReadonlySet<Step> = new Set<Step>([
  "changes plan", "cancels", "undoes the cancellation", "comes back and pays",
]);

export type OwnerEmail =
  | "receipt" | "payment failed" | "bookings paused" | "cancellation scheduled" | "subscription canceled";

export type Status = "active" | "past_due" | "paused" | "canceling" | "canceled";

/** The price a charge was made at, and how much of it a credit paid instead of the card. */
export type PaidAt = "first plan" | "other plan" | "first plan (all from credit)" | "first plan ($10 from credit)";

export type Scenario = {
  name: string;
  steps: readonly Step[];
  /** Every charge, in order, by the price it was made at: the plan first bought, or the one changed to. */
  charges: readonly PaidAt[];
  /** Owner emails besides the receipts: there is always exactly one receipt per charge and one welcome. */
  emails: readonly Exclude<OwnerEmail, "receipt">[];
  /** Emails that are rightly not sent when the news arrives only after it stopped being true. */
  notSentWhenLate?: readonly OwnerEmail[];
  status: Status;
  newBookings: boolean;
};

const BUY: Step = "signs up and pays";

export const SCENARIOS: readonly Scenario[] = [
  { name: "First purchase", steps: [BUY], charges: ["first plan"], emails: [], status: "active", newBookings: true },
  {
    name: "Pay pressed twice", steps: ["presses Pay twice, returns, and pays"],
    charges: ["first plan"], emails: [], status: "active", newBookings: true,
  },
  { name: "Renewal", steps: [BUY, "renews"], charges: ["first plan", "first plan"], emails: [], status: "active", newBookings: true },
  {
    name: "Renewals paid from credit", steps: [BUY, "gets a month of credit", "renews", "gets $10 of credit", "renews"],
    charges: ["first plan", "first plan (all from credit)", "first plan ($10 from credit)"], emails: [], status: "active", newBookings: true,
  },
  {
    name: "Failed renewal", steps: [BUY, "renewal is declined", "is declined again"],
    charges: ["first plan"], emails: ["payment failed"], status: "past_due", newBookings: true,
  },
  {
    name: "Failed renewal, unpaid for a week", steps: [BUY, "renewal is declined", "seven days pass", "is declined again"],
    charges: ["first plan"], emails: ["payment failed", "bookings paused"], status: "paused", newBookings: false,
  },
  {
    name: "Recovery in the first week", steps: [BUY, "renewal is declined", "card is fixed"],
    charges: ["first plan", "first plan"], emails: ["payment failed"], notSentWhenLate: ["payment failed"], status: "active", newBookings: true,
  },
  {
    name: "Recovery after the pause", steps: [BUY, "renewal is declined", "seven days pass", "card is fixed"],
    charges: ["first plan", "first plan"], emails: ["payment failed", "bookings paused"], status: "active", newBookings: true,
  },
  {
    name: "Plan change", steps: [BUY, "changes plan", "renews"],
    charges: ["first plan", "other plan"], emails: [], status: "active", newBookings: true,
  },
  {
    name: "Cancellation scheduled", steps: [BUY, "cancels"],
    charges: ["first plan"], emails: ["cancellation scheduled"], status: "canceling", newBookings: true,
  },
  {
    name: "Cancellation undone", steps: [BUY, "cancels", "undoes the cancellation", "renews"],
    charges: ["first plan", "first plan"], emails: ["cancellation scheduled"], status: "active", newBookings: true,
  },
  {
    name: "Cancellation completed", steps: [BUY, "cancels", "paid period ends"],
    charges: ["first plan"], emails: ["cancellation scheduled"], status: "canceled", newBookings: false,
  },
  {
    name: "Stripe gives up", steps: [BUY, "renewal is declined", "is declined again", "Stripe gives up"],
    charges: ["first plan"], emails: ["payment failed", "subscription canceled"], notSentWhenLate: ["payment failed"], status: "canceled", newBookings: false,
  },
  {
    name: "Coming back after a cancellation", steps: [BUY, "cancels", "paid period ends", "comes back and pays", "renews"],
    charges: ["first plan", "first plan", "first plan"], emails: ["cancellation scheduled"], status: "active", newBookings: true,
  },
  {
    name: "Coming back after non-payment", steps: [BUY, "renewal is declined", "Stripe gives up", "comes back and pays"],
    charges: ["first plan", "first plan"], emails: ["payment failed", "subscription canceled"], notSentWhenLate: ["payment failed"], status: "active", newBookings: true,
  },
  {
    name: "A whole subscription life",
    steps: [
      BUY, "renews", "renewal is declined", "seven days pass", "card is fixed", "changes plan", "renews", "cancels", "undoes the cancellation",
      "cancels", "paid period ends", "comes back and pays", "renews",
    ],
    charges: ["first plan", "first plan", "first plan", "other plan", "other plan", "other plan"],
    emails: ["payment failed", "bookings paused", "cancellation scheduled", "cancellation scheduled"], status: "active", newBookings: true,
  },
];

export const DELIVERIES = {
  "in order": "Each event arrives once, as it happens.",
  repeated: "Each event arrives twice at the same moment, the owner presses each button twice, and every job runs twice.",
  delayed: "Events, the first purchase's included, wait until the owner next acts in Hone, a week passes or the story ends, then arrive oldest first.",
  "out of order": "Events, the first purchase's included, wait until the owner next acts in Hone, a week passes or the story ends, then arrive newest first.",
} as const;
export type Delivery = keyof typeof DELIVERIES;
export const PLANS = ["solo", "studio"] as const;
export type Plan = (typeof PLANS)[number];

/**
 * KNOWN DEFECT, found by this rehearsal and not fixed here. When Stripe sends an old, already handled invoice event again
 * after one of these stories, the owner is unaffected but Hone stores a critical operator alert saying a paid invoice was
 * refused or not applied. The alert is false: the invoice was applied the first time. After a plan change the first
 * invoice no longer matches the plan (lib/subscriptions/paid-signup.ts); after a restart the old subscription no longer
 * matches the purchase, and that check runs before the one for repeated events (0481's apply_hone_billing_invoice).
 * Each story lists exactly the alerts it stores, sorted by name; any other story must store none.
 */
export const FALSE_ALARM_ON_OLD_EVENTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["Plan change", ["paid_invoice_not_applied_for_operator"]],
  ["Coming back after a cancellation", ["paid_invoice_refused_for_operator"]],
  ["Coming back after non-payment", ["failed_renewal_refused_for_operator", "paid_invoice_refused_for_operator"]],
  ["A whole subscription life", [
    "paid_invoice_not_applied_for_operator", "paid_invoice_refused_for_operator", "paid_invoice_refused_for_operator", "paid_invoice_refused_for_operator",
  ]],
]);

/** The table as docs/billing/SUBSCRIPTION-REHEARSAL.md prints it. */
export function scenarioTable(): string {
  const cell = (words: readonly string[]) => (words.length === 0 ? "none" : words.join(", "));
  return [
    "| Scenario | What happens | Charges | Owner emails, besides one welcome and one receipt per charge | Ends as | New bookings |",
    "| --- | --- | --- | --- | --- | --- |",
    ...SCENARIOS.map((s) => "| " + [
      s.name, s.steps.join(", "), s.charges.length + ": " + s.charges.join(", "), cell(s.emails), s.status, s.newBookings ? "yes" : "no",
    ].join(" | ") + " |"),
  ].join("\n");
}
export const DELIVERY_NAMES = Object.keys(DELIVERIES) as Delivery[];
