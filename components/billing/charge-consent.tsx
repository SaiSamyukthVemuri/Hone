"use client";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { AgreedPrice } from "@/lib/subscriptions/agreed-price";
import { CHARGE_CONSENT_LABEL, chargeConsentDetails, chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import { renewalDay } from "@/lib/subscriptions/renewal-day";
import type { PlanKey } from "@/lib/subscriptions/plans";

export function ChargeConsentBox({ value, label, details, children }: { value: string; label: string; details: string; children?: ReactNode }) {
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
        {children}
      </p>
    </div>
  );
}

function NextPayment() {
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => setDay(renewalDay(new Date())), []);
  return day && <span className="mt-1.5 block">If you pay today, your next payment is on {day}.</span>;
}

export function ChargeConsentCheckbox({ plan, offer = null }: { plan: PlanKey; offer?: AgreedPrice | null }) {
  return (
    <ChargeConsentBox value={chargeConsentValue(plan, offer)} label={CHARGE_CONSENT_LABEL} details={chargeConsentDetails(plan, offer)}>
      <NextPayment />
    </ChargeConsentBox>
  );
}
