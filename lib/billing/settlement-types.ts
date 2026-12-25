import { INSURANCE_UNREADABLE_ERROR } from "@/lib/insurance/visit-insurance";
import { TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";
export const SETTLEMENT_METHODS = [
  "paid_cash",
  "paid_e_transfer",
  "paid_other_external",
  "waived",
  "still_owes",
] as const;

export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

export const PRACTITIONER_METHODS = [
  "paid_e_transfer",
  "paid_cash",
  "paid_other_external",
  "still_owes",
] as const;

export type PractitionerSettlementMethod = (typeof PRACTITIONER_METHODS)[number];

export const EXTERNALLY_COLLECTED_METHODS = [
  "paid_cash",
  "paid_e_transfer",
  "paid_other_external",
] as const;

export function isSettlementMethod(value: unknown): value is SettlementMethod {
  return (
    typeof value === "string" &&
    (SETTLEMENT_METHODS as readonly string[]).includes(value)
  );
}

export function isPractitionerMethod(
  value: unknown,
): value is PractitionerSettlementMethod {
  return (
    typeof value === "string" &&
    (PRACTITIONER_METHODS as readonly string[]).includes(value)
  );
}

export function isExternallyCollected(method: SettlementMethod): method is (typeof EXTERNALLY_COLLECTED_METHODS)[number] {
  return (EXTERNALLY_COLLECTED_METHODS as readonly string[]).includes(method);
}

export type SettlementResultCode =
  | "recorded"
  | "corrected"
  | "already_settled"
  | "fee_changed"
  | "stale_target"
  | "card_payment_exists"
  | "not_completed"
  | "not_found"
  | "not_owner"
  | "owner_only"
  | "invalid_input"
  | "tax_timezone_missing"
  | "tax_unavailable"
  | "insurance_unreadable";

export type AppointmentSettlement = {
  id: string;
  appointmentId: string;
  method: SettlementMethod;
  amountCents: number;
  quotedAmountCents: number | null;
  subtotalCents: number | null;
  currency?: string | null;
  recordedAt: string;
  supersedesId: string | null;
};

export const SETTLEMENT_ACTION_LABEL: Record<SettlementMethod, string> = {
  paid_cash: "Cash",
  paid_e_transfer: "E-transfer",
  paid_other_external: "Other external",
  waived: "Fee waived",
  still_owes: "Still owes",
};

export const SETTLEMENT_BADGE_LABEL: Record<SettlementMethod, string> = {
  paid_cash: "Paid · cash",
  paid_e_transfer: "Paid · e-transfer",
  paid_other_external: "Paid · other",
  waived: "Fee waived",
  still_owes: "Still owes",
};

export const SETTLEMENT_RESULT_MESSAGE: Record<SettlementResultCode, string> = {
  recorded: "Recorded.",
  corrected: "Correction recorded.",
  already_settled:
    "This appointment already has a recorded outcome, so nothing was added.",
  fee_changed: "The booked price has changed. Reopen checkout to review the current fee.",
  stale_target:
    "This record was already corrected by someone else. Reload to see the current outcome.",
  card_payment_exists:
    "Hone has already taken card payment for this appointment. Refund it first if that is wrong.",
  not_completed: "Only a completed appointment can have an outcome recorded.",
  not_found: "Appointment not found in this studio.",
  not_owner: "Only the studio owner can do that.",
  owner_only: "Only the studio owner can waive a fee.",
  invalid_input:
    "That outcome could not be recorded. Check the amount, or ask the studio owner to review this service's price.",
  tax_timezone_missing: TAX_TIMEZONE_MISSING_MESSAGE,
  tax_unavailable: TAX_UNAVAILABLE_MESSAGE,
  insurance_unreadable: INSURANCE_UNREADABLE_ERROR,
};
