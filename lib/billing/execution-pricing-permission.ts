import {
  loadFailureMessage,
  type AuthoritativeAmountLoad,
} from "@/lib/billing/authoritative-session-payment";
import { unresolvedAmountMessage } from "@/lib/billing/session-payment-amount";

export type ExecutionPricingPermission =
  | { allow: true }
  | { allow: false; error: string };

export const PRICING_UNCONFIRMED_ERROR =
  "The current price for this session could not be confirmed, so this charge was not run. Please try again.";

export function decideExecutionPricingPermission(
  load: AuthoritativeAmountLoad | null,
): ExecutionPricingPermission {
  if (load === null) {
    return { allow: false, error: PRICING_UNCONFIRMED_ERROR };
  }
  if (!load.ok) {
    return { allow: false, error: loadFailureMessage(load.failure) };
  }

  const result = load.result;
  switch (result.kind) {
    case "resolved":
      return { allow: true };

    // Constraint: a currently free visit must never be charged, whatever was prepared.
    case "free":
      return {
        allow: false,
        error: `${result.serviceName} is free. No payment is required, so this charge was not run.`,
      };

    case "missing_service":
    case "missing_price":
    case "ambiguous_custom_pricing":
    case "invalid_custom_pricing":
      return { allow: false, error: unresolvedAmountMessage(result) };
  }
}
