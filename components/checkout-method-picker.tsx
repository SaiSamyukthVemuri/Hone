"use client";

import { Option, OptionGroup } from "@/components/ui/option";
import { PRACTITIONER_METHODS, SETTLEMENT_ACTION_LABEL, type SettlementMethod } from "@/lib/billing/settlement-types";

export type CheckoutMethod = "stripe" | SettlementMethod;

export function CheckoutMethodPicker({
  method, onSelect, isOwner, disabled = false, showStripe = true, stripeUnavailable, waiverOnly = false, savedCard = null, omit = [],
}: {
  method: CheckoutMethod | null;
  onSelect: (method: CheckoutMethod) => void;
  isOwner: boolean;
  disabled?: boolean;
  showStripe?: boolean;
  stripeUnavailable?: string;
  waiverOnly?: boolean;
  savedCard?: string | null;
  omit?: readonly CheckoutMethod[];
}) {
  const offered: CheckoutMethod[] = waiverOnly ? (isOwner ? ["waived"] : []) : isOwner ? [...PRACTITIONER_METHODS, "waived"] : [...PRACTITIONER_METHODS];
  const methods = offered.filter(m => !omit.includes(m));
  if (showStripe && !waiverOnly) methods.unshift("stripe");
  return (
    <OptionGroup legend="Payment method or outcome" disabled={disabled} className="grid grid-cols-2 gap-2">
      {methods.map(option => {
        const card = option === "stripe";
        return (
          <Option
            key={option}
            kind="button"
            label={card ? "Card" : option === "waived" ? "Waive fee" : SETTLEMENT_ACTION_LABEL[option]}
            description={card && !stripeUnavailable && savedCard ? <span data-testid="checkout-saved-card">Saved card: {savedCard}</span> : undefined}
            disabledReason={card ? stripeUnavailable : undefined}
            selected={method === option}
            onClick={() => onSelect(option)}
            data-testid={`settlement-open-${option}`}
            className={card || methods.length === 1 ? "col-span-2" : undefined}
          />
        );
      })}
    </OptionGroup>
  );
}
