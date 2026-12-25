"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChargeConsentCheckbox } from "@/components/billing/charge-consent";
import { agreedPriceLabel, type AgreedPrice } from "@/lib/subscriptions/agreed-price";
import { PLUS_TAX } from "@/lib/marketing/content";
import { parsePlanKey, PLAN_KEYS, planPriceLabel, PLANS, teamAllowance, type PlanKey } from "@/lib/subscriptions/plans";

export function PlanChoice({ plan, children, offer = null }: { plan: PlanKey | null; children: ReactNode; offer?: AgreedPrice | null }) {
  const agreed = (key: PlanKey) => (offer?.plan === key ? offer : null);
  const [chosen, setChosen] = useState(plan);
  const group = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const restored = parsePlanKey(group.current?.querySelector<HTMLInputElement>("input:checked")?.value);
    if (restored) setChosen(restored);
  }, []);
  return (
    <>
      <fieldset ref={group} className="grid gap-2">
        <legend className="mb-2 font-medium">Your plan</legend>
        {PLAN_KEYS.map((key) => (
          <label key={key} className="flex items-start gap-2 rounded border p-3">
            <input
              type="radio"
              name="plan"
              value={key}
              defaultChecked={plan === key}
              onChange={() => setChosen(key)}
              required
              className="mt-1"
            />
            <span>
              <strong>
                {PLANS[key].label}, {offer?.plan === key ? agreedPriceLabel(offer) : planPriceLabel(key)}
              </strong>
              <span className="block text-sm">{PLUS_TAX}. {teamAllowance(key)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {children}
      {chosen && <ChargeConsentCheckbox plan={chosen} offer={agreed(chosen)} />}
    </>
  );
}
