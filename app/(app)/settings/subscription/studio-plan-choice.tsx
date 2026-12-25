import { randomUUID } from "node:crypto";
import { beginStudioPlanCheckout } from "@/app/(auth)/no-access/checkout-action";
import { PaymentConfirmation } from "@/components/billing/payment-confirmation";
import { PlanChoice } from "@/components/billing/plan-choice";
import { PolicyConsentCheckbox } from "@/components/billing/policy-consent";
import { StudioCountryChoice } from "@/components/billing/studio-country-choice";
import { PendingButton } from "@/components/pending-button";
import { SettingsViewHeading } from "@/components/settings/view-heading";
import { STUDIO_COUNTRY_REQUIRED } from "@/lib/billing/signup-country";
import { HONE_CONTACT } from "@/lib/commercial/statement";
import { CHARGE_CONSENT_REQUIRED } from "@/lib/subscriptions/charge-consent";
import type { AgreedPrice } from "@/lib/subscriptions/agreed-price";
import { parsePlanKey, PLANS, type PlanKey } from "@/lib/subscriptions/plans";
import { POLICY_CONSENT_REQUIRED, POLICY_NOT_IN_FORCE } from "@/lib/subscriptions/policy-consent";

const REASONS: Record<string, string> = {
  "checkout-input": "Choose Solo or Studio.",
  "checkout-country": STUDIO_COUNTRY_REQUIRED,
  "checkout-terms": POLICY_NOT_IN_FORCE,
  "checkout-charge": CHARGE_CONSENT_REQUIRED,
  "checkout-price": "The price for your studio is not the one you confirmed. Read it again below and confirm it. You were not charged.",
  "checkout-consent": POLICY_CONSENT_REQUIRED,
  "checkout-open": "You already have an open checkout for something else. Finish it, or try again in 30 minutes.",
  "checkout-expired": "Your earlier checkout expired. Choose your plan again.",
  "checkout-unavailable": "Checkout is not available right now. You were not charged. Please try again.",
  "another-ineligible": "Only an owner of this studio can choose its plan.",
  "already-paid": "This studio already has a plan. Refresh the page to see it.",
  "team-too-big": "Your team and open invitations do not fit this plan. Choose Studio, or change your team first.",
  "studio-currency": `Your studio's country and currency do not match a plan. Write to ${HONE_CONTACT}.`,
  "other-owner": "Another owner of this studio is at the checkout now. Ask them, or try again in 35 minutes.",
};

const contact = <a href={"mailto:" + HONE_CONTACT} className="underline underline-offset-2">{HONE_CONTACT}</a>;

export function StudioPlanChoice({ studio, open, askCountry, query, offer, agreed = null }: {
  studio: { id: string; name: string }; open: boolean; askCountry: boolean; query: { plan?: string; reason?: string }; offer: AgreedPrice | null; agreed?: { plan: PlanKey; headline: string } | null;
}) {
  const heading = <SettingsViewHeading title="Subscription">{studio.name} has no subscription.</SettingsViewHeading>;
  if (query.reason === "confirming-payment") {
    return (
      <section className="flex flex-col gap-8">
        {heading}
        <p role="status" className="text-sm">We are confirming your payment. Your plan appears here when it is ready.</p>
        <PaymentConfirmation />
      </section>
    );
  }
  if (!open) return <section className="flex flex-col gap-8">{heading}<p className="text-sm">To choose a plan, write to {contact}.</p></section>;
  const problem = query.reason && Object.hasOwn(REASONS, query.reason) ? REASONS[query.reason] : null;
  return (
    <section className="flex flex-col gap-8">
      {heading}
      {problem && <p role="alert" className="text-sm text-danger-fg">{problem}</p>}
      {agreed && <p role="status" className="max-w-prose rounded-lg border border-line p-3 text-sm"><strong>Your agreement.</strong> {agreed.headline} Choose {PLANS[agreed.plan].label} to pay this price.</p>}
      <form action={beginStudioPlanCheckout.bind(null, studio.id)} className="grid max-w-prose gap-5">
        <input type="hidden" name="request" value={randomUUID()} />
        <PlanChoice plan={parsePlanKey(query.plan) ?? offer?.plan ?? agreed?.plan ?? null} offer={offer}>
          {askCountry && <StudioCountryChoice />}
          <p className="text-sm">
            The plan starts and your card is charged when you pay, also if free time is left. Your clients, team and records stay as they are.
            If you cancel later, new bookings and chart entries pause at the end of the paid month.
          </p>
        </PlanChoice>
        <PolicyConsentCheckbox />
        <div><PendingButton variant="primary" busyLabel="Opening checkout…">Continue to payment</PendingButton></div>
        <p className="text-sm text-fg-muted">Do you need a larger team? Write to {contact}.</p>
      </form>
    </section>
  );
}
