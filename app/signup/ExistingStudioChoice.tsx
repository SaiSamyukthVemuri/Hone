import { randomUUID } from "node:crypto";
import { beginAnotherStudioCheckout } from "@/app/(auth)/no-access/checkout-action";
import { PolicyConsentCheckbox } from "@/components/billing/policy-consent";
import { Button } from "@/components/ui/button";
import { readOwnerBilling } from "@/lib/subscriptions/owner-billing";
import { PLANS, type PlanKey } from "@/lib/subscriptions/plans";
import { POLICY_CONSENT_REQUIRED } from "@/lib/subscriptions/policy-consent";
import { openOwnedStudio } from "./existing-actions";

type Owned = { studioId: string; studioName: string };

// What a return to this choice means (the another-studio Checkout and its refusals). Fixed text only; an unknown reason
// shows nothing.
const REASONS: Record<string, string> = {
  "another-confirm": "Tick the confirmation to create another studio.",
  "another-ineligible": "This account can’t start another studio. Email hello@hone.care.",
  "confirming-payment": "We’re confirming your payment. Your new studio appears here once it’s ready; refresh to check.",
  "checkout-input": "Choose Solo or Studio.",
  "checkout-open": "Another plan already has an open checkout. Resume that plan or try again after it expires.",
  "checkout-unavailable": "Checkout is temporarily unavailable. Please try again.",
  "checkout-expired": "Your previous checkout expired. Choose your plan again.",
  "checkout-consent": POLICY_CONSENT_REQUIRED,
};

// Sam (6 Dec): a signed-in owner who chose a plan is never sent back to their studio silently. Each studio they own is
// listed with an explicit choice; the chosen plan travels with whichever path they take. The third path, another studio,
// is intentional only (#1878): a confirmation to tick and a request token minted for this rendering, which keys the purchase
// (0430), so a double submit, a retry or a return from Stripe reuses it instead of buying a duplicate.
export async function ExistingStudioChoice({ plan, studios, reason }: { plan: PlanKey; studios: Owned[]; reason?: string }) {
  const label = PLANS[plan].label;
  const notice = reason && Object.hasOwn(REASONS, reason) ? REASONS[reason] : null;
  const request = randomUUID();
  const rows = await Promise.all(
    studios.map(async (s) => ({ ...s, billing: (await readOwnerBilling(s.studioId)).billing })),
  );
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center gap-5 px-6">
      <h1 className="text-3xl font-semibold">You already have a Hone studio</h1>
      <p>
        You chose the {label} plan · US${PLANS[plan].unitAmount / 100}/month. Choose what to do next. Nothing changes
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
            <p className="text-sm">
              {studioName}&rsquo;s plan was arranged with Hone. Email hello@hone.care to change it.
            </p>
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
            // Through the ownership-checked selection, so an owner of several studios manages THIS one, not whichever
            // studio is currently selected.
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
            <input type="checkbox" name="confirm_another" value="yes" required />
            <span>I want a separate, additional studio on the {label} plan, with its own subscription.</span>
          </label>
          <PolicyConsentCheckbox />
          <Button type="submit">Continue to payment for a new studio</Button>
        </form>
      </section>
    </main>
  );
}
