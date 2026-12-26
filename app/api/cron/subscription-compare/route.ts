import { readSubscriptions } from "@/lib/admin/console-reads";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { findDifferences } from "@/lib/subscriptions/compare";
import { alertDifferences, alertNotCompared } from "@/lib/subscriptions/compare-alert";
import { alertKeyRefusal } from "@/lib/subscriptions/key-refusal-alert";
import { billingRuntimeEnabled } from "@/lib/subscriptions/plans";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SECOND_LOOK_MS = 60_000;
// Constraint: the host stops the job at maxDuration without a word, so it gives up earlier and says so.
const GIVE_UP_MS = 240_000;

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) return new Response(null, { status: 401 });
  if (!billingRuntimeEnabled(process.env)) return new Response(null, { status: 404 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stripe = createBillingStripeClient(process.env);
    const looks = findDifferences({
      env: process.env,
      readHone: () => readSubscriptions(createAdminClient()),
      listStripe: stripe.allSubscriptions,
      readStripe: stripe.findSubscription,
    }, () => new Promise((done) => setTimeout(done, SECOND_LOOK_MS)));
    const differences = await Promise.race([looks, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("the comparison took too long")), GIVE_UP_MS);
    })]);
    const saved = await alertDifferences(differences);
    return Response.json({ differences: differences.length }, { status: saved ? 200 : 503 });
  } catch (error) {
    await alertKeyRefusal(error, "/api/cron/subscription-compare");
    await alertNotCompared();
    return new Response(null, { status: 503 });
  } finally {
    clearTimeout(timer);
  }
}
