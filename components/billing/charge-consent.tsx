"use client";
import { useId, type ReactNode } from "react";
import { NextPayment } from "@/components/billing/next-payment";
import { CHARGE_CONSENT_LABEL, chargeConsentDetails, chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import type { PlanKey } from "@/lib/subscriptions/plans";

export function ChargeConsentTick({ value, label, describedBy }: { value: string; label: string; describedBy: string }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        key={value}
        type="checkbox"
        name="charge_consent"
        value={value}
        required
        aria-describedby={describedBy}
        className="mt-0.5 h-4 w-4 shrink-0"
      />
      <span>{label}</span>
    </label>
  );
}

export function ChargeConsentBox({ value, label, details, children }: { value: string; label: string; details: string; children?: ReactNode }) {
  const id = useId();
  return (
    <div className="grid gap-1.5 text-sm">
      <ChargeConsentTick value={value} label={label} describedBy={id} />
      <p id={id} className="pl-6">
        {details}
        {children}
      </p>
    </div>
  );
}

export function ChargeConsentCheckbox({ plan }: { plan: PlanKey }) {
  return (
    <ChargeConsentBox value={chargeConsentValue(plan)} label={CHARGE_CONSENT_LABEL} details={chargeConsentDetails(plan)}>
      <NextPayment className="mt-1.5 block" />
    </ChargeConsentBox>
  );
}
