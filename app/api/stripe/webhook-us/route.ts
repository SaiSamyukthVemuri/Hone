import { POST as handleStripeWebhook } from "@/app/api/stripe/webhook/route";
import { runWithWebhookPlatform } from "@/lib/stripe/webhook-platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return runWithWebhookPlatform("US", () => handleStripeWebhook(req));
}
