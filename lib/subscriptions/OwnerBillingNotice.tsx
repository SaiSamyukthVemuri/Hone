import Link from "next/link";
import { readOwnerBilling } from "./owner-billing";
import { isSelfServeCheckoutEnabled } from "./plans";

// Sam (6 Dec): no standing subscription section on ordinary pages. This renders only when the owner has something to
// act on: a failed renewal in its grace period, paused new work, or a canceled subscription. Everything else
// (an active plan, a scheduled cancellation that has not ended yet) lives in Settings, Subscription.
export async function OwnerBillingNotice({ studioId }: { studioId: string }) {
  if (!isSelfServeCheckoutEnabled(process.env)) return null;
  const { billing } = await readOwnerBilling(studioId);
  if (!billing) return null;
  let message: string;
  let action: string;
  if (billing.status === "canceled") {
    message = "Studio access is paused because the subscription was canceled.";
    action = "Restart subscription";
  } else if (billing.status === "paused" && billing.deadline) {
    message = "New bookings and charts are paused until payment is received.";
    action = "Pay now";
  } else if (billing.status === "past_due" && billing.deadline) {
    message = "Your Hone renewal payment failed. Update your payment method during the seven-day grace period.";
    action = "Update payment";
  } else {
    return null;
  }
  return (
    <aside role="status" className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-2 text-sm">
      <span>{message}</span>
      <Link href="/settings/subscription" className="underline">
        {action}
      </Link>
    </aside>
  );
}
