import "server-only";
import { createBillingStripeClient } from "./billing-client";
import { formatBillingDate } from "./billing-deadline";

export async function readNextChargeDate(
  { customer, subscription }: { customer: string; subscription: string },
  studio: { timezone: string | null },
): Promise<string | null> {
  try {
    const { renews } = await createBillingStripeClient(process.env).billingProfile(customer, subscription);
    return renews ? formatBillingDate(renews, studio.timezone) : null;
  } catch {
    return null;
  }
}
