"use client";

import { useId } from "react";

import { cx } from "@/components/ui/control-base";
import { Option, OptionGroup } from "@/components/ui/option";
import { PRACTITIONER_METHODS, SETTLEMENT_ACTION_LABEL, type SettlementMethod } from "@/lib/billing/settlement-types";

export type CheckoutMethod = "stripe" | SettlementMethod;

export const CHOOSE_METHOD_FIRST = "Choose a payment method first.";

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
  const noteId = useId();
  const cardNote = stripeUnavailable || (savedCard ? <span data-testid="checkout-saved-card">Saved card: {savedCard}</span> : null);
  return (
    <OptionGroup legend="Payment method or outcome" disabled={disabled} className="grid grid-cols-2 gap-2">
      {methods.map(option => {
        const note = option === "stripe" ? cardNote : null;
        return (
          <div key={option} className={cx("grid", (option === "stripe" || methods.length === 1) && "col-span-2")}>
            <Option
              kind="button"
              label={option === "stripe" ? "Card" : option === "waived" ? "Waive fee" : SETTLEMENT_ACTION_LABEL[option]}
              disabled={option === "stripe" && Boolean(stripeUnavailable)}
              selected={method === option}
              onClick={() => onSelect(option)}
              aria-describedby={note ? noteId : undefined}
              data-testid={`settlement-open-${option}`}
              className="col-start-1 row-start-1"
            />
            {note ? <p id={noteId} className="pointer-events-none relative col-start-1 row-start-1 pb-3 pl-12 pr-4 pt-8.5 text-xs text-fg-muted">{note}</p> : null}
          </div>
        );
      })}
    </OptionGroup>
  );
}
