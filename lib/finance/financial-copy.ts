import type { FinancialUnknownCause } from "./financial-fact";

export const SERVICE_VALUE_IS_NOT_MONEY =
  "Service value is what the work was priced at. It is not money collected.";

export const EXTERNAL_PAYMENTS_UNKNOWN_NOT_ZERO =
  "Payments taken outside Hone are unknown, not zero. Hone records no cash, no e-transfer and no payment taken outside Hone unless a practitioner writes it down.";

export const HISTORY_BEFORE_OUTCOMES =
  "Before Hone could record cash, e-transfer and waived fees, no such record exists for a visit. Those visits are unknown, not zero.";

export const PAST_STILL_CONFIRMED_IS_A_RECORD_STATE =
  "Past, still confirmed counts appointments whose start time has passed while the record still says confirmed. That describes the record, not the visit: it does not mean the visit happened, was missed, or was cancelled.";

export const PERMANENT_LINES = [
  SERVICE_VALUE_IS_NOT_MONEY,
  EXTERNAL_PAYMENTS_UNKNOWN_NOT_ZERO,
  HISTORY_BEFORE_OUTCOMES,
] as const;

export const UNKNOWN_LABEL: Record<FinancialUnknownCause, string> = {
  not_recorded: "Nothing recorded",
  unavailable: "Can't show this right now",
  unknowable: "Hone can't know this",
  not_yet_supported: "Not supported yet",
  not_enumerable: "Too much to total",
};

export const UNKNOWN_EXPLANATION: Record<FinancialUnknownCause, string> = {
  not_recorded:
    "Nobody has said what happened here yet. This is not zero, and it is not a free visit.",
  unavailable:
    "A read Hone depends on did not come back, so there is no figure to show. These figures are unavailable, not zero.",
  unknowable:
    "No record of this was ever kept, so there is nothing to find and nothing for you to do.",
  not_yet_supported:
    "Hone can answer this and does not answer it yet. It is coming in a later release; it says nothing about your studio.",
  not_enumerable:
    "This period has more activity than one read can total, so no partial figure is shown. Choose a shorter period.",
};

export const UNKNOWN_ACTION: Partial<Record<FinancialUnknownCause, string>> = {
  not_recorded: "Review these visits",
  unavailable: "Try again",
  not_enumerable: "Choose a shorter period",
};

export const DISPOSITION_CHAIN_NOT_YET =
  "How this period's completed work was settled is not on this screen yet: card payments, money collected outside Hone, amounts still owed and waived amounts.";

export const MONEY_BRIDGES_NOT_YET =
  "The amount of the card payments Hone verified, and what a practitioner recorded collecting outside Hone, are not on this screen yet. They are different measurements from the service value above and will be shown apart from it.";
