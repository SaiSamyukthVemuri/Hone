import "server-only";
import { createBillingStripeClient } from "./billing-client";
import { formatBillingDate } from "./billing-deadline";

export async function readNextCharge(
  { customer, subscription }: { customer: string; subscription: string },
  studio: { timezone: string | null },
) {
  try {
    const { renews, monthly, monthlyPlan } = await createBillingStripeClient(process.env).billingProfile(customer, subscription);
    return renews ? { startsOn: formatBillingDate(renews, studio.timezone), monthly, monthlyPlan } : null;
  } catch {
    return null;
  }
}
