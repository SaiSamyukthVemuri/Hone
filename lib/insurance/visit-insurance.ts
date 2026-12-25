// Constraint: "unreadable" is never treated as "no insurance".
export type VisitInsurance = { copayCents: number | null } | "unreadable" | null;

export const missingFunction = (error: unknown): boolean =>
  ["PGRST202", "42883"].includes((error as { code?: string } | null)?.code ?? "");

export const INSURANCE_UNREADABLE_ERROR = "Hone could not check whether insurance pays part of this visit, so no payment was taken. Reload the page and try again.";
export const TAKE_CLIENT_PART_ERROR = "Insurance pays part of this visit, so its full price can't go on the client's card. Use Take the client's part in checkout.";

// Constraint: a card charge outside the visit's bill is only for a smaller amount still owed on an insured visit.
export function insuredCardRefusal(insurance: VisitInsurance, charge: { cents: number; bookedCents: number; stillOwed: boolean }): string | null {
  if (insurance === "unreadable") return INSURANCE_UNREADABLE_ERROR;
  if (!insurance || (charge.stillOwed && charge.cents < charge.bookedCents)) return null;
  return TAKE_CLIENT_PART_ERROR;
}
