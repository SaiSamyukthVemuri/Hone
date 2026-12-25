import { randomUUID } from "node:crypto";
import { beginAnotherStudioCheckout } from "@/app/(auth)/no-access/checkout-action";
import { ChargeConsentCheckbox } from "@/components/billing/charge-consent";
import { PolicyConsentCheckbox } from "@/components/billing/policy-consent";
import { Button } from "@/components/ui/button";
import { readOwnerBilling } from "@/lib/subscriptions/owner-billing";
import { planPriceLabel, PLANS, type PlanKey } from "@/lib/subscriptions/plans";
import { CHARGE_CONSENT_REQUIRED } from "@/lib/subscriptions/charge-consent";
import { POLICY_CONSENT_REQUIRED, POLICY_NOT_IN_FORCE } from "@/lib/subscriptions/policy-consent";
import { STUDIO_COUNTRY_REQUIRED } from "@/lib/billing/signup-country";
import { StudioCountryChoice } from "@/components/billing/studio-country-choice";
import { openOwnedStudio } from "./existing-actions";

type Owned = { studioId: string; studioName: string };

const REASONS: Record<string, string> = {
  "another-confirm": "Tick the confirmation to create another studio.",
  "another-ineligible": "This account can’t start another studio. Email hello@hone.care.",
  "confirming-payment": "We’re confirming your payment. Your new studio appears here once it’s ready; refresh to check.",
  "checkout-input": "Choose Solo or Studio.",
  "checkout-open": "You already have an open checkout for another plan or country. Resume it or try again after it expires.",
  "checkout-unavailable": "Checkout is temporarily unavailable. Please try again.",
  "checkout-expired": "Your previous checkout has ended. Choose your plan again.",
  "checkout-consent": POLICY_CONSENT_REQUIRED,
  "checkout-terms": POLICY_NOT_IN_FORCE,
  "checkout-charge": CHARGE_CONSENT_REQUIRED,
  "checkout-country": STUDIO_COUNTRY_REQUIRED,
};

export async function ExistingStudioChoice({ plan, studios, reason }: { plan: PlanKey; studios: Owned[]; reason?: string }) {
  const label = PLANS[plan].label;
  const notice = reason && Object.hasOwn(REASONS, reason) ? REASONS[reason] : null;
  const request = randomUUID();
  const rows = await Promise.all(
    studios.map(async (s) => ({ ...s, billing: (await readOwnerBilling(s.studioId)).billing })),
  );
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center gap-5 px-6 py-10">
      <h1 className="text-3xl font-semibold">You already have a Hone studio</h1>
      <p>
        You chose the {label} plan, {planPriceLabel(plan)}. Choose what to do next. Nothing changes
        until you confirm.
      </p>
      {notice && <p role="status">{notice}</p>}
      {rows.map(({ studioId, studioName, billing }) => (
        <section key={studioId} className="grid gap-3 rounded border p-4">
          <h2 className="font-semibold">{studioName}</h2>
          <form action={openOwnedStudio}>
            <input type="hidden" name="studio_id" value={studioId} />
            <input type="hidden" name="plan" value={plan} />
            <input type="hidden" name="next" value="dashboard" />
            <Button type="submit">Open {studioName}</Button>
          </form>
          {!billing ? (
            <form action={openOwnedStudio}>
              <input type="hidden" name="studio_id" value={studioId} />
              <input type="hidden" name="plan" value={plan} />
              <input type="hidden" name="next" value="plan" />
              <Button type="submit">Choose the {label} plan for {studioName}</Button>
              <p className="mt-1 text-sm">It has no subscription. Its clients, team and records stay. You confirm in Settings, Subscription.</p>
            </form>
          ) : billing.plan === plan && billing.status === "active" ? (
            <p className="text-sm">
              {studioName} is already on the {label} plan.
            </p>
          ) : billing.status === "active" ? (
            <form action={openOwnedStudio}>
              <input type="hidden" name="studio_id" value={studioId} />
              <input type="hidden" name="plan" value={plan} />
              <input type="hidden" name="next" value="plan" />
              <Button type="submit" variant="primary">
                Change {studioName} to {label}
              </Button>
              <p className="mt-1 text-sm">You review the change in Settings, Subscription before it applies.</p>
            </form>
          ) : (
            <form action={openOwnedStudio}>
              <input type="hidden" name="studio_id" value={studioId} />
              <input type="hidden" name="plan" value={plan} />
              <input type="hidden" name="next" value="subscription" />
              <p className="text-sm">Its subscription needs attention first.</p>
              <Button type="submit">Manage {studioName}&rsquo;s subscription</Button>
            </form>
          )}
        </section>
      ))}
      <section aria-labelledby="another-studio" className="grid gap-3 rounded border p-4">
        <h2 id="another-studio" className="font-semibold">Create another studio</h2>
        <p className="text-sm">
          A new, separate studio with its own team, clients and {label} subscription. Your existing studios don&rsquo;t
          change. You add the new studio&rsquo;s details after payment.
        </p>
        <form action={beginAnotherStudioCheckout} className="grid gap-3">
          <input type="hidden" name="plan" value={plan} />
          <input type="hidden" name="request" value={request} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirm_another" value="yes" required className="mt-0.5 h-4 w-4 shrink-0" />
            <span>I want a separate, additional studio on the {label} plan, with its own subscription.</span>
          </label>
          <StudioCountryChoice />
          <ChargeConsentCheckbox plan={plan} />
          <PolicyConsentCheckbox />
          <Button type="submit">Continue to payment for a new studio</Button>
        </form>
      </section>
    </main>
  );
}
