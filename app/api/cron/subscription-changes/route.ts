import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { billingRuntimeEnabled } from "@/lib/subscriptions/plans";
import { alertKeyRefusal } from "@/lib/subscriptions/key-refusal-alert";
import { processSubscriptionChange } from "@/lib/subscriptions/subscription-change";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) return new Response(null, { status: 401 });
  if (!billingRuntimeEnabled(process.env)) return new Response(null, { status: 404 });
  try {
    for (let n = 0; n < 20; n++) {
      if (await processSubscriptionChange(null) === "idle") break;
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    await alertKeyRefusal(error, "/api/cron/subscription-changes");
    return new Response(null, { status: 503 });
  }
}
