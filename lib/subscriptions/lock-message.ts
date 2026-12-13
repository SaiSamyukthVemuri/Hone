export const BILLING_LOCK_STAFF_MESSAGE = "Hone can't add new records right now. Please ask the studio owner.";

export function isBillingLockError(error: { message?: string | null } | null | undefined): boolean {
  const message = error?.message ?? "";
  return message.includes("subscription_payment_required") || message.includes("subscription_canceled");
}
