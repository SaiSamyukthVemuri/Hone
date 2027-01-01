import Stripe from "stripe";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { KEY_REFUSED_EVENT } from "./key-refusal";

export async function alertKeyRefusal(error: unknown, route: string): Promise<void> {
  const { StripePermissionError, StripeAuthenticationError } = Stripe.errors;
  const permission = error instanceof StripePermissionError;
  if (!permission && !(error instanceof StripeAuthenticationError)) return;
  const kind = permission ? "permission_missing" : "key_not_accepted";
  await recordOpsAlertDurably({
    severity: "critical",
    event: KEY_REFUSED_EVENT,
    message:
      "Stripe refused Hone's subscription billing key, so a billing step did not happen. Nothing was granted. " +
      "The server log line billing_stripe_key_refused names the request. Give the key that permission in Stripe (docs/billing/STRIPE-KEY-PERMISSIONS.md), " +
      "or put the right key in Vercel and redeploy. Hone and Stripe try again by themselves for a limited time: then check the webhook's failed events in Stripe and resend them.",
    route,
    safeDetails: { kind },
    dedupeKey: [route, kind, new Date().toISOString().slice(0, 10)].join(":"),
  });
}
