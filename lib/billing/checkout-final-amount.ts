import {
  formatCadFromCents,
  parseCadAmountToCents,
} from "@/lib/billing/cad-amount";
import {
  SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH,
  SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH,
} from "@/lib/billing/session-payment-types";

export type CheckoutFinalAmountDecision =
  | { kind: "prepare"; amountCents: number; internalNote: string | null }
  // $0.00. A calm, non-error outcome: nothing is prepared and nothing is wrong.
  | { kind: "no_charge_required"; message: string }
  // Any refusal. `error` is practitioner-facing and leaks nothing.
  | { kind: "reject"; error: string };

export const REFERENCE_CHANGED_ERROR =
  "The booked service price changed. Refresh and review the current checkout amount before preparing payment.";

export const AMOUNT_BLANK_ERROR = "Enter the final charge, for example 120.00.";
export const AMOUNT_MALFORMED_ERROR =
  "Enter the final charge as a dollar amount with at most two decimals, for example 120.00.";

export function amountAboveCeilingError(ceilingCents: number): string {
  return `The final charge must be ${formatCadFromCents(ceilingCents)} or less.`;
}

export const OWNER_ONLY_AMOUNT_ERROR =
  "Only the studio owner can change the final charge. Prepare at the booked price, or ask the owner to apply the adjustment.";

export const ADJUSTMENT_REASON_REQUIRED_ERROR =
  "Add a short reason for the adjustment in words, for example a client discount or an aftercare product.";

const BLANK_FILLERS = /[⠀ᅟᅠㅤﾠ]/gu;

const NON_CONTENT = /[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{M}]/gu;

export function hasMeaningfulAdjustmentReason(reason: string): boolean {
  const classified = reason
    .replace(BLANK_FILLERS, "")
    .replace(NON_CONTENT, "");
  return /[\p{L}\p{N}]/u.test(classified);
}

export const ADJUSTMENT_REASON_TOO_LONG_ERROR =
  `Keep the adjustment reason under ${SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH} characters.`;

export const NOTE_AND_REASON_TOO_LONG_ERROR =
  `The internal note and the adjustment reason together must be under ${SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH} characters. Shorten one of them.`;

export const NO_CHARGE_REQUIRED_MESSAGE = "No charge is required at $0.00.";

export function adjustmentAuditLine(input: {
  referenceCents: number;
  finalCents: number;
  reason: string;
}): string {
  return `Checkout adjusted from ${formatCadFromCents(
    input.referenceCents,
  )} to ${formatCadFromCents(input.finalCents)}. Reason: ${input.reason}`;
}

export function decideCheckoutFinalAmount(input: {
  referenceCents: number;
  ceilingCents: number;
  expectedReferenceRaw: string;
  requestedFinalRaw: string;
  adjustmentReasonRaw: string;
  internalNoteRaw: string;
  // Security: derived server-side; never accept this from a form field.
  actorIsOwner: boolean;
}): CheckoutFinalAmountDecision {
  const {
    referenceCents,
    ceilingCents,
    expectedReferenceRaw,
    requestedFinalRaw,
    adjustmentReasonRaw,
    internalNoteRaw,
    actorIsOwner,
  } = input;

  if (!/^\d+$/.test(expectedReferenceRaw)) {
    return { kind: "reject", error: REFERENCE_CHANGED_ERROR };
  }
  const expectedCents = Number(expectedReferenceRaw);
  if (!Number.isSafeInteger(expectedCents) || expectedCents <= 0) {
    return { kind: "reject", error: REFERENCE_CHANGED_ERROR };
  }
  if (expectedCents !== referenceCents) {
    return { kind: "reject", error: REFERENCE_CHANGED_ERROR };
  }

  const parsed = parseCadAmountToCents(requestedFinalRaw, ceilingCents);
  if (!parsed.ok) {
    switch (parsed.reason) {
      case "blank":
        return { kind: "reject", error: AMOUNT_BLANK_ERROR };
      case "malformed":
        return { kind: "reject", error: AMOUNT_MALFORMED_ERROR };
      case "above_ceiling":
        return {
          kind: "reject",
          error: amountAboveCeilingError(ceilingCents),
        };
    }
  }
  const finalCents = parsed.cents;

  if (finalCents === 0) {
    return { kind: "no_charge_required", message: NO_CHARGE_REQUIRED_MESSAGE };
  }

  const internalNote = internalNoteRaw.trim();
  const unchanged = finalCents === referenceCents;

  if (unchanged) {
    if (internalNote.length > SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH) {
      return { kind: "reject", error: NOTE_AND_REASON_TOO_LONG_ERROR };
    }
    return {
      kind: "prepare",
      amountCents: finalCents,
      internalNote: internalNote.length > 0 ? internalNote : null,
    };
  }

  if (!actorIsOwner) {
    return { kind: "reject", error: OWNER_ONLY_AMOUNT_ERROR };
  }

  const reason = adjustmentReasonRaw.replace(/\s+/g, " ").trim();
  if (!hasMeaningfulAdjustmentReason(reason)) {
    return { kind: "reject", error: ADJUSTMENT_REASON_REQUIRED_ERROR };
  }
  if (reason.length > SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH) {
    return { kind: "reject", error: ADJUSTMENT_REASON_TOO_LONG_ERROR };
  }

  const auditLine = adjustmentAuditLine({
    referenceCents,
    finalCents,
    reason,
  });
  const composed =
    internalNote.length > 0 ? `${internalNote}\n\n${auditLine}` : auditLine;
  if (composed.length > SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH) {
    return { kind: "reject", error: NOTE_AND_REASON_TOO_LONG_ERROR };
  }

  return { kind: "prepare", amountCents: finalCents, internalNote: composed };
}
