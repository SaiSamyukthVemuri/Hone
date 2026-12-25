"use client";
import { useId, useState, type ReactNode } from "react";
import { ChargeConsentTick } from "@/components/billing/charge-consent";
import { NextPayment } from "@/components/billing/next-payment";
import { PolicyConsentCheckbox } from "@/components/billing/policy-consent";
import { StudioCountryChoice } from "@/components/billing/studio-country-choice";
import { Button } from "@/components/ui/button";
import { Option, OptionGroup } from "@/components/ui/option";
import { CHARGE_CONSENT_LABEL, chargeConsentLines, chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import { PLAN_KEYS, planPriceLabel, PLANS, teamAllowance, type PlanKey } from "@/lib/subscriptions/plans";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 py-3 sm:grid-cols-[7.5rem_1fr] sm:gap-4">
      <dt className="text-sm font-medium">{label}</dt>
      <dd className="text-sm leading-relaxed text-fg-muted">{children}</dd>
    </div>
  );
}

export function PurchaseReview({ plan, country = null, changeable = true }: { plan: PlanKey | null; country?: string | null; changeable?: boolean }) {
  const [chosen, setChosen] = useState(plan);
  const [choosing, setChoosing] = useState(plan === null);
  const id = useId();
  const lines = chosen && chargeConsentLines(chosen);
  return (
    <>
      <StudioCountryChoice country={country} />
      <section aria-label="Your subscription" className="rounded-xl border border-line bg-surface px-4 py-4 sm:px-5">
        {chosen && !choosing && (
          <div className="flex items-start justify-between gap-3 pb-3">
            <div className="grid gap-0.5">
              <h2 className="text-base font-semibold">Hone {PLANS[chosen].label}</h2>
              <p className="text-sm text-fg-muted">{teamAllowance(chosen)}</p>
            </div>
            <div className="grid shrink-0 justify-items-end whitespace-nowrap">
              <p className="text-base font-semibold tabular-nums">{planPriceLabel(chosen)}</p>
              {changeable && (
                <Button variant="quiet" size="sm" onClick={() => setChoosing(true)}>
                  Change plan
                </Button>
              )}
            </div>
            <input type="hidden" name="plan" value={chosen} />
          </div>
        )}
        {choosing && (
          <div className="pb-3">
            <OptionGroup legend="Choose your plan">
              {PLAN_KEYS.map((key) => (
                <Option
                  key={key}
                  kind="radio"
                  name="plan"
                  value={key}
                  required
                  checked={chosen === key}
                  onChange={() => setChosen(key)}
                  label={`${PLANS[key].label}, ${planPriceLabel(key)}`}
                  description={teamAllowance(key)}
                />
              ))}
            </OptionGroup>
          </div>
        )}
        {lines && (
          <div id={id}>
            <dl className="divide-y divide-line border-t border-line">
              <Row label="First payment">{lines.today}</Row>
              <Row label="Taxes">{lines.taxes}</Row>
              <Row label="Renewal">{lines.renewal}</Row>
              <Row label="Canceling">{lines.cancel}</Row>
            </dl>
            <NextPayment className="block border-t border-line pt-3 text-sm text-fg" />
          </div>
        )}
      </section>
      <fieldset className="grid gap-3">
        <legend className="pb-2 text-sm font-medium">Agreements</legend>
        <PolicyConsentCheckbox />
        {chosen && <ChargeConsentTick value={chargeConsentValue(chosen)} label={CHARGE_CONSENT_LABEL} describedBy={id} />}
      </fieldset>
    </>
  );
}
