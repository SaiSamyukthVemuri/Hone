import Link from "next/link";
import { readOwnerBilling } from "./owner-billing";
import { isSelfServeCheckoutEnabled } from "./plans";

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
