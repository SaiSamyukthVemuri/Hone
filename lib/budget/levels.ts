export const CLIENT_BUDGET_CONTEXT_RELATION = "client_budget_context";

export const CLIENT_BUDGET_LEVELS = [
  "no_stated_limit",
  "somewhat_limited",
  "severely_limited",
] as const;

export type ClientBudgetLevel = (typeof CLIENT_BUDGET_LEVELS)[number];

export const CLIENT_BUDGET_LEVEL_LABELS: Record<ClientBudgetLevel, string> = {
  no_stated_limit: "No stated limit",
  somewhat_limited: "Somewhat limited",
  severely_limited: "Severely limited",
};

export const MAX_BUDGET_NOTE_LENGTH = 20000;

export function parseClientBudgetLevel(
  value: unknown,
): ClientBudgetLevel | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return (CLIENT_BUDGET_LEVELS as readonly string[]).includes(trimmed)
    ? (trimmed as ClientBudgetLevel)
    : null;
}

export function isClientBudgetLevel(
  value: unknown,
): value is ClientBudgetLevel {
  return (
    typeof value === "string" &&
    (CLIENT_BUDGET_LEVELS as readonly string[]).includes(value)
  );
}
