export const BILLING_LOCK_STAFF_MESSAGE = "Hone can't add new records right now. Please ask the studio owner.";
export const BILLING_LOCK_OWNER_MESSAGE =
  "New bookings and chart entries are paused until your Hone subscription is paid. Open Settings, Subscription to pay.";

export const BILLING_LOCK_OWNER_CANCELED_MESSAGE =
  "New bookings and chart entries are paused because your Hone subscription was canceled. Open Settings, Subscription to restart it.";

type LockError = { message?: string | null } | null | undefined;

export function billingLockOwnerMessage(error: LockError): string {
  return (error?.message ?? "").includes("subscription_canceled") ? BILLING_LOCK_OWNER_CANCELED_MESSAGE : BILLING_LOCK_OWNER_MESSAGE;
}

export function billingLockMessage(role: string | null | undefined, error: LockError): string {
  return role === "owner" ? billingLockOwnerMessage(error) : BILLING_LOCK_STAFF_MESSAGE;
}

export function isBillingLockError(error: LockError): boolean {
  const message = error?.message ?? "";
  return message.includes("subscription_payment_required") || message.includes("subscription_canceled");
}
