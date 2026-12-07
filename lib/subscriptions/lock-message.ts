export const BILLING_LOCK_STAFF_MESSAGE = "Hone can't add new records right now. Please ask the studio owner.";
export const BILLING_LOCK_OWNER_MESSAGE =
  "New bookings and chart entries are paused until your Hone subscription is paid. Open Settings, Subscription to pay.";

export function billingLockMessage(role: string | null | undefined): string {
  return role === "owner" ? BILLING_LOCK_OWNER_MESSAGE : BILLING_LOCK_STAFF_MESSAGE;
}

export function isBillingLockError(error: { message?: string | null } | null | undefined): boolean {
  const message = error?.message ?? "";
  return message.includes("subscription_payment_required") || message.includes("subscription_canceled");
}
