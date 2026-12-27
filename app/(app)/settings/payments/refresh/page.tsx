import { redirect } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import {
  createConnectOnboardingLink,
  createOrLoadConnectedAccountForStudio,
} from "@/lib/stripe/account";
import { getAppOrigin } from "@/lib/stripe/server";
import { platformFeeHoldsStripeSetup } from "@/lib/billing/platform-fee-acceptance";
import { thrownErrorClass, stripeErrorFields } from "@/lib/logging/error-class";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";

export const dynamic = "force-dynamic";

export default async function StripeOnboardingRefreshPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <OwnerOnlyNotice>Only the studio owner can manage payments.</OwnerOnlyNotice>
    );
  }

  if (await platformFeeHoldsStripeSetup(studio.id)) redirect("/settings/payments/setup");

  try {
    const { stripeAccountId } = await createOrLoadConnectedAccountForStudio(
      studio.id,
    );
    const url = await createConnectOnboardingLink({
      studioId: studio.id,
      stripeAccountId,
      appOrigin: getAppOrigin(),
    });
    redirect(url);
  } catch (err) {
    if (typeof err === "object" && err !== null && "digest" in err) {
      throw err;
    }
    console.error(
      JSON.stringify({
        event: "stripe_refresh_page_failed",
        errorClass: thrownErrorClass(err),
        ...stripeErrorFields(err),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    redirect("/settings/payments");
  }
}
