import type { StudioSubscription } from "@/lib/admin/console-reads";
import type { BillingSubscription } from "./billing-client";
import { matchesBillingMode } from "./billing-mode";
import { planPriceOf, type SubscriptionEnv } from "./plans";

export const DIFFERENCES = {
  missing: "Hone has a studio on this subscription, and Stripe does not know the subscription.",
  owner: "The subscription belongs to another Stripe customer, or to the other Stripe mode, than Hone saved.",
  ended: "Stripe ended the subscription and Hone did not. The studio may be open without a payment.",
  still_charging: "Hone ended the subscription and Stripe did not. The owner may still be charged.",
  unpaid: "Stripe waits for a payment and Hone does not. The seven days and the emails to the owner have not started.",
  paid: "Hone waits for a payment and Stripe does not. The studio may be closed or close soon although nothing is owed.",
  plan: "Stripe charges for another plan than the one the studio has in Hone.",
  price: "Stripe charges a price that Hone does not know. The next renewal will not be applied.",
  end_date: "The day the subscription ends is not the same in Hone and in Stripe.",
  unknown: "Stripe charges for a Hone subscription that belongs to no studio in Hone.",
} as const;

export type DifferenceKind = keyof typeof DIFFERENCES;
export type Difference = { kind: DifferenceKind; subscription: string; studio: string | null; hone: string; stripe: string };

const OVER: ReadonlySet<string> = new Set(["canceled", "incomplete_expired"]);
const OWES: ReadonlySet<string> = new Set(["past_due", "unpaid"]);
const NOT_STARTED = "incomplete";
const DAY_MS = 86_400_000;

function endOf(sub: BillingSubscription): number | null {
  const end = sub.cancel_at ?? (sub.cancel_at_period_end ? sub.items[0]?.current_period_end ?? null : null);
  return end === null ? null : end * 1000;
}

// Constraint: the alert store takes 2027-01-15 for a phone number and hides it, so the month is a word.
const day = (at: number | null) => (at === null ? "none" : new Date(at).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" }));

// Constraint: only what Hone acts on is compared, so each difference is something a person has to look at.
export function compareSubscription(row: StudioSubscription, sub: BillingSubscription | null, env: SubscriptionEnv): Difference[] {
  const found = (kind: DifferenceKind, hone: string, stripe: string): Difference => ({ kind, subscription: row.subscription, studio: row.studioId, hone, stripe });
  if (!sub) return row.canceledAt ? [] : [found("missing", row.status, "none")];
  if (sub.customer !== row.customer || !matchesBillingMode(env, sub.livemode)) return [found("owner", row.customer, sub.customer)];
  const over = OVER.has(sub.status);
  if (row.canceledAt) return over ? [] : [found("still_charging", "canceled", sub.status)];
  if (over) return [found("ended", row.status, sub.status)];
  const differences: Difference[] = [];
  const owes = OWES.has(sub.status);
  if (owes && !row.unpaidSince) differences.push(found("unpaid", row.status, sub.status));
  if (!owes && row.unpaidSince && !row.writtenOff) differences.push(found("paid", row.status, sub.status));
  // Constraint: a change the owner just asked for is still on its way to Stripe.
  if (row.pending) return differences;
  const [item] = sub.items;
  const price = sub.items.length === 1 ? planPriceOf(item.price.id, env) : null;
  if (!price || item.quantity !== 1 || item.price.unit_amount !== price.amount) differences.push(found("price", row.plan, item?.price.id ?? "none"));
  else if (price.plan !== row.plan) differences.push(found("plan", row.plan, price.plan));
  const [mine, theirs] = [row.cancelAt ? Date.parse(row.cancelAt) : null, endOf(sub)];
  if ((mine === null) !== (theirs === null) || Math.abs((mine ?? 0) - (theirs ?? 0)) >= DAY_MS) differences.push(found("end_date", day(mine), day(theirs)));
  return differences;
}

// Constraint: Hone's Stripe account can bill for other things, so only Hone's own metadata counts.
export function unknownToHone(sub: BillingSubscription, known: ReadonlySet<string>, env: SubscriptionEnv): Difference | null {
  if (known.has(sub.id) || OVER.has(sub.status) || sub.status === NOT_STARTED) return null;
  if (!sub.metadata.hone_attempt_id || !matchesBillingMode(env, sub.livemode)) return null;
  return { kind: "unknown", subscription: sub.id, studio: null, hone: "none", stripe: sub.status };
}

export type CompareReads = {
  env: SubscriptionEnv;
  readHone: () => Promise<StudioSubscription[] | null>;
  listStripe: () => Promise<BillingSubscription[]>;
  readStripe: (id: string) => Promise<BillingSubscription | null>;
};

async function compareOnce({ env, readHone, listStripe, readStripe }: CompareReads): Promise<Difference[]> {
  const listed = new Map((await listStripe()).map((sub) => [sub.id, sub]));
  const rows = await readHone();
  if (!rows) throw new Error("Hone's subscriptions could not be read");
  const known = new Set(rows.map((row) => row.subscription));
  const differences: Difference[] = [];
  for (const row of rows) differences.push(...compareSubscription(row, listed.get(row.subscription) ?? (await readStripe(row.subscription)), env));
  for (const sub of listed.values()) {
    const unknown = unknownToHone(sub, known, env);
    if (unknown) differences.push(unknown);
  }
  return differences;
}

export const differenceKey = (d: Difference) => [d.kind, d.subscription, d.hone, d.stripe].join(":");

// Constraint: an event can be on its way, so only what a second look also finds is a difference.
export async function findDifferences(reads: CompareReads, pause: () => Promise<void>): Promise<Difference[]> {
  const first = new Set((await compareOnce(reads)).map(differenceKey));
  if (first.size === 0) return [];
  await pause();
  return (await compareOnce(reads)).filter((d) => first.has(differenceKey(d)));
}
