import Link from "next/link";
import { readOwnerAgreement } from "@/lib/commercial/owner-agreement";
import { formatBillingDeadline } from "./billing-deadline";
import { readOwnerBilling } from "./owner-billing";
import { billingRuntimeEnabled } from "./plans";

export async function OwnerBillingNotice({ studioId, timeZone }: { studioId: string; timeZone: string | null }) {
  if (!billingRuntimeEnabled(process.env)) return null;
  const { billing } = await readOwnerBilling(studioId);
  if (!billing) return null;
  let message: string;
  let action: string;
  if (billing.status === "canceled") {
    // Constraint: free access given after the cancellation has its own notice, OwnerFreeTimeNotice.
    if (await readOwnerAgreement(studioId).catch(() => null)) return null;
    message = "New bookings and chart entries are paused because the subscription was canceled.";
    action = "Restart subscription";
  } else if (billing.status === "paused" && billing.deadline) {
    message = "New bookings and charts are paused until payment is received.";
    action = "Pay now";
  } else if (billing.status === "past_due" && billing.deadline) {
    message = `Your Hone renewal payment failed. Pay before ${formatBillingDeadline(billing.deadline, timeZone)} to keep new bookings and chart entries available.`;
    action = "Update payment";
  } else {
    return null;
  }
  return (
    <aside role="status" className="mx-auto flex max-w-[86rem] items-center gap-3 px-4 py-2 text-sm md:px-8">
      <span>{message}</span>
      <Link href="/settings/subscription" className="underline">
        {action}
      </Link>
    </aside>
  );
}
