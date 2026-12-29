import "server-only";
import { claimOpsAlertOnce, recordOpsAlertDurably } from "@/lib/ops/alerts";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { DIFFERENCES, differenceKey, type Difference } from "./compare";

export const DIFFERENCE_EVENT = "subscription_differs_from_stripe";
const ROUTE = "app/api/cron/subscription-compare";
const AT_ONCE = 5;
const RETRY_MS = 2_000;
const BUDGET_MS = 30_000;
const LIMIT_MS = 8_000;
const today = () => new Date().toISOString().slice(0, 10);

type Outcome = "done" | "unread" | "unsaved";

// Constraint: one open alert for each difference; once closed, a difference that stays gets a new one.
async function isOpen(difference: string): Promise<boolean | null> {
  const { data, error } = await createAdminClient().from("ops_alerts").select("id")
    .eq("event", DIFFERENCE_EVENT).eq("safe_details->>difference", difference).is("resolved_at", null).limit(1);
  return error || !Array.isArray(data) ? null : data.length > 0;
}

async function alertDifference(found: Difference): Promise<Outcome> {
  const difference = differenceKey(found);
  const open = await isOpen(difference);
  if (open !== false) return open ? "done" : "unread";
  const claim = await claimOpsAlertOnce({
    severity: "critical",
    event: DIFFERENCE_EVENT,
    message: "Hone and Stripe do not agree about a Hone subscription. " + DIFFERENCES[found.kind] +
      " Hone corrected nothing. Look at the subscription in Stripe and at the studio in Admin, then decide.",
    route: ROUTE,
    safeDetails: { difference, kind: found.kind, subscription_id: found.subscription, studio_id: found.studio, in_hone: found.hone, in_stripe: found.stripe },
    dedupeKey: difference + ":" + today(),
  });
  return claim === "unrecorded" ? "unsaved" : "done";
}

async function withinLimit(work: Promise<Outcome>): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Outcome>((done) => { timer = setTimeout(() => done("unsaved"), LIMIT_MS); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// Constraint: a write without an answer may be saved without its email, so the summary counts it.
export async function alertDifferences(found: readonly Difference[]): Promise<boolean> {
  const until = Date.now() + BUDGET_MS;
  const unsure = new Set<Difference>();
  let left = [...found];
  for (let attempt = 0; attempt < 2 && left.length > 0; attempt++) {
    if (attempt > 0) await new Promise((done) => setTimeout(done, RETRY_MS));
    const again: Difference[] = [];
    for (let i = 0; i < left.length; i += AT_ONCE) {
      const some = left.slice(i, i + AT_ONCE);
      const outcomes = Date.now() < until ? await Promise.all(some.map((one) => withinLimit(alertDifference(one)))) : some.map((): Outcome => "unread");
      outcomes.forEach((outcome, n) => {
        if (outcome === "unsaved") unsure.add(some[n]);
        if (outcome !== "done") again.push(some[n]);
      });
    }
    left = again;
  }
  const count = new Set([...unsure, ...left]).size;
  if (count > 0) await alertIncomplete(count);
  return left.length === 0;
}

async function alertIncomplete(count: number): Promise<void> {
  await recordOpsAlertDurably({
    severity: "critical",
    event: "subscription_alerts_incomplete",
    message: `Hone and Stripe do not agree about some Hone subscriptions, and ${count} of the alerts about it may be missing in Admin or came without an email. Compare the open alerts in Admin with Stripe. Nothing was changed. The next daily comparison writes what is still missing.`,
    route: ROUTE,
    safeDetails: { count },
    dedupeKey: today(),
  }, { signal: AbortSignal.timeout(LIMIT_MS) });
}

export async function alertNotCompared(): Promise<void> {
  await recordOpsAlertDurably({
    severity: "critical",
    event: "subscription_compare_failed",
    message: "The daily comparison of Hone's subscriptions with Stripe could not finish, so a difference may be unseen. Nothing was changed. It runs again tomorrow.",
    route: ROUTE,
    dedupeKey: today(),
  }, { signal: AbortSignal.timeout(LIMIT_MS) });
}
