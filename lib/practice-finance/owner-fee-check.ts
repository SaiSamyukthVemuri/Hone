import "server-only";

import { checkPlatformFees } from "@/lib/billing/platform-fee-settlement";

import { checkStripeForStudio, type CheckResult } from "./stripe-records";

export type OwnerFeeCheck = CheckResult | { readonly ok: false; readonly complete: false; readonly changed: 0; readonly failure: "fees_unfinished" };

// Constraint: settling can return a part of Hone's fee, so Stripe's balance is read only after it ended.
// Security: the caller has proved the owner; both checks read and write that one studio only.
export async function checkFeesForOwner(studio: { readonly id: string; readonly timezone: string }, deadline: number): Promise<OwnerFeeCheck> {
  const now = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), Math.max(0, deadline - now)); });
  // Constraint: no new payment in the second half of the time, and one that fails stays unknown.
  const settling = checkPlatformFees(new Date(), { studioId: studio.id, deadline: now + (deadline - now) / 2 }).catch(() => null);
  const ended = await Promise.race([settling, late]).finally(() => clearTimeout(timer));
  if (ended === "late") return { ok: false, complete: false, changed: 0, failure: "fees_unfinished" };
  return checkStripeForStudio(studio, { deadline });
}

export const FEES_UNFINISHED = "Stripe took too long to answer, so Hone's transaction fee isn't fully checked yet. Try again in a few minutes.";

// Constraint: after a failed read Books may hold a fee that was returned since, so no file shows it as final.
export function exportCheckProblem(checked: OwnerFeeCheck): string | null {
  if (checked.ok || checked.failure === "no_account" || checked.failure === "not_started") return null;
  return checked.failure === "fees_unfinished" ? `${FEES_UNFINISHED} Nothing was exported.` : "Stripe couldn't be read just now. Nothing was exported. Try again later. If it stays, contact Hone.";
}
