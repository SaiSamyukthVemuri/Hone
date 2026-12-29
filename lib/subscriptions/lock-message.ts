export const BILLING_LOCK_STAFF_MESSAGE = "Hone can't add new records right now. Please ask the studio owner.";

export const BILLING_LOCK_OWNER_MESSAGE =
  "New bookings and chart entries are paused until your Hone subscription is paid. Open Settings, Subscription to pay.";

export const BILLING_LOCK_OWNER_CANCELED_MESSAGE =
  "New bookings and chart entries are paused because your Hone subscription was canceled. Open Settings, Subscription to restart it.";

export const RECORDS_KEPT = "You can still view, edit and export your records, and chart visits booked before the pause.";

export const FREE_TIME_LOCK_OWNER_MESSAGE =
  "New bookings and chart entries are paused because your free access to Hone ended. Open Settings, Subscription to see how to continue.";

type LockError = { message?: string | null } | null | undefined;

export function billingLockOwnerMessage(error: LockError): string {
  const message = error?.message ?? "";
  if (message.includes("free_access_ended")) return FREE_TIME_LOCK_OWNER_MESSAGE;
  return message.includes("subscription_canceled") ? BILLING_LOCK_OWNER_CANCELED_MESSAGE : BILLING_LOCK_OWNER_MESSAGE;
}

export function isBillingLockError(error: LockError): boolean {
  const message = error?.message ?? "";
  return message.includes("subscription_payment_required") || message.includes("subscription_canceled") || message.includes("free_access_ended");
}
