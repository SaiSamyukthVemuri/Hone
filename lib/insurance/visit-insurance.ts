// Constraint: "unreadable" is never treated as "no insurance".
export type VisitInsurance = { copayCents: number | null } | "unreadable" | null;

export const missingFunction = (error: unknown): boolean =>
  ["PGRST202", "42883"].includes((error as { code?: string } | null)?.code ?? "");

export const INSURANCE_UNREADABLE_ERROR = "Hone could not check whether insurance pays part of this visit, so no payment was taken. Reload the page and try again.";
export const TAKE_CLIENT_PART_ERROR = "Insurance pays part of this visit, so its full price can't go on the client's card. Use Take the client's part in checkout.";

export const OVER_CLIENT_PART_ERROR = "That is more than the client's part of this visit, because insurance pays part of it. Enter a smaller amount, or first set the copay on the client's insurance or the client's share on the claim.";

// Constraint: the claim's share decides, then the copay. With neither, never the whole price.
export function clientLimit(copayCents: number | null, share: number | "waiting" | "none", visit: { priceCents: number; paidCents: number }): number | null {
  if (share === "none") return null;
  const most = share === "waiting" ? copayCents ?? visit.priceCents - 1 : share;
  return Math.max(0, most - visit.paidCents);
}
