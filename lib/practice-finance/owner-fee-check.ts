import "server-only";

import { checkPlatformFees } from "@/lib/billing/platform-fee-settlement";

import { checkStripeForStudio, type CheckResult } from "./stripe-records";

// Security: the caller has proved the owner; both checks read and write that one studio only.
export async function checkFeesForOwner(studio: { readonly id: string; readonly timezone: string }, deadline: number): Promise<CheckResult> {
  const [, checked] = await Promise.all([
    // Constraint: a payment this cannot settle stays unknown, and Books says so.
    checkPlatformFees(new Date(), { studioId: studio.id, deadline }).catch(() => null),
    checkStripeForStudio(studio, { deadline }),
  ]);
  return checked;
}
