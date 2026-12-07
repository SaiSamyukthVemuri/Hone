import "server-only";
import type Stripe from "stripe";
import { requireStripeForStudio, resolveStudioPlatform, StripePlatformUnavailableError, type PaymentIdentity, type PlatformPurpose } from "@/lib/stripe/studio-platform";
import {
  assertFakeStripeNotRequestedInDeployment,
  isE2eFakeStripeEnabled,
} from "@/lib/stripe/e2e-fake-guard";
import { createFakeStripe } from "@/lib/stripe/e2e-fake-stripe";

// Security: the only place the fake processor can be substituted.
export async function getSessionPaymentStripe(studioId: string, purpose: PlatformPurpose, payment?: PaymentIdentity): Promise<Stripe> {
  assertFakeStripeNotRequestedInDeployment();
  if (isE2eFakeStripeEnabled()) {
    const route = await resolveStudioPlatform(studioId, purpose, process.env, payment);
    if (!route.ok) throw new StripePlatformUnavailableError(route.reason);
    return createFakeStripe();
  }
  const stripe = await requireStripeForStudio(studioId, purpose, payment);
  return stripe;
}
