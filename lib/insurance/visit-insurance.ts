// Constraint: "unreadable" is never treated as "no insurance".
export type VisitInsurance = { copayCents: number | null } | "unreadable" | null;

export const missingFunction = (error: unknown): boolean =>
  ["PGRST202", "42883"].includes((error as { code?: string } | null)?.code ?? "");

export const INSURANCE_UNREADABLE_ERROR = "Hone could not check whether insurance pays part of this visit, so no payment was taken. Reload the page and try again.";
export const TAKE_CLIENT_PART_ERROR = "Insurance pays part of this visit, so its full price can't go on the client's card. Use Take the client's part in checkout.";

export const ONLY_WHAT_IS_OWED_ERROR = "Insurance pays part of this visit, so its full price can't go on the client's card yet. Enter a smaller amount that the client owes, or set the client's share on the claim first.";

// Constraint: outside its bill, an insured visit's card is only for what is recorded as still owed.
export function insuredCardRefusal(insurance: VisitInsurance, charge: { cents: number; bookedCents: number; stillOwed: boolean; clientOwes?: number | null }): string | null {
  if (insurance === "unreadable") return INSURANCE_UNREADABLE_ERROR;
  if (!insurance) return null;
  if (!charge.stillOwed) return TAKE_CLIENT_PART_ERROR;
  return charge.cents < charge.bookedCents || charge.cents <= (charge.clientOwes ?? 0) ? null : ONLY_WHAT_IS_OWED_ERROR;
}
