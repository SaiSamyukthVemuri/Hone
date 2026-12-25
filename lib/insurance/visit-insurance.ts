// Constraint: "unreadable" is never treated as "no insurance".
export type VisitInsurance = { copayCents: number | null } | "unreadable" | null;

export const missingFunction = (error: unknown): boolean =>
  ["PGRST202", "42883"].includes((error as { code?: string } | null)?.code ?? "");
