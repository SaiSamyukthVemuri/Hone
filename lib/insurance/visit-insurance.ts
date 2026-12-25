// Constraint: "unreadable" is never treated as "no insurance".
export type VisitInsurance = { copayCents: number | null } | "unreadable" | null;

export const missingFunction = (error: unknown): boolean =>
  ["PGRST202", "42883"].includes((error as { code?: string } | null)?.code ?? "");

export const INSURANCE_UNREADABLE_ERROR = "Hone could not check whether insurance pays part of this visit, so no payment was taken. Reload the page and try again.";
export const TAKE_CLIENT_PART_ERROR = "Insurance pays part of this visit, so its full price can't go on the client's card. Use Take the client's part in checkout.";

export const OVER_CLIENT_PART_ERROR = "That is more than the client's part of this visit, because insurance pays part of it. Enter a smaller amount, or first set the copay on the client's insurance or the client's share on the claim.";

// Constraint: the share on the claim decides, then the copay on file. With neither, only the whole open amount is refused.
export function clientLimit(insurance: { copayCents: number | null }, part: number | "waiting" | undefined, visit: { openCents: number; paidCents: number }): number | null {
  if (typeof part === "number") return part;
  if (part === undefined) return null;
  return insurance.copayCents === null ? Math.max(0, visit.openCents - 1) : Math.max(0, insurance.copayCents - visit.paidCents);
}
