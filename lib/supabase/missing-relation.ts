const MISSING_RELATION_CODES = new Set(["PGRST205", "42P01"]);

type MaybePostgrestError = {
  code?: unknown;
  message?: unknown;
};

function namesRelation(message: string, relation: string): boolean {
  const escaped = relation.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\bpublic\\.${escaped}(?![A-Za-z0-9_])`).test(message);
}

export function isMissingRelationError(
  error: unknown,
  relation: string,
): boolean {
  if (error === null || typeof error !== "object") return false;
  const { code, message } = error as MaybePostgrestError;
  if (typeof code !== "string" || !MISSING_RELATION_CODES.has(code)) {
    return false;
  }
  if (typeof message !== "string" || message.length === 0) return false;
  return namesRelation(message, relation);
}
