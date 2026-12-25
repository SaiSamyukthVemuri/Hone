import { useId } from "react";
import type { AgreedPrice } from "@/lib/subscriptions/agreed-price";
import { CHARGE_CONSENT_DETAILS, chargeConsentLabel, chargeConsentValue, OFFER_CONSENT_DETAILS } from "@/lib/subscriptions/charge-consent";
import type { PlanKey } from "@/lib/subscriptions/plans";

export function ChargeConsentBox({ value, label, details }: { value: string; label: string; details: string }) {
  const id = useId();
  return (
    <div className="grid gap-1.5 text-sm">
      <label className="flex items-start gap-2">
        <input
          key={value}
          type="checkbox"
          name="charge_consent"
          value={value}
          required
          aria-describedby={id}
          className="mt-0.5 h-4 w-4 shrink-0"
        />
        <span>{label}</span>
      </label>
      <p id={id} className="pl-6">
        {details}
      </p>
    </div>
  );
}

export function ChargeConsentCheckbox({ plan, offer = null }: { plan: PlanKey; offer?: AgreedPrice | null }) {
  return <ChargeConsentBox value={chargeConsentValue(plan, offer)} label={chargeConsentLabel(plan, offer)} details={offer ? OFFER_CONSENT_DETAILS : CHARGE_CONSENT_DETAILS} />;
}
