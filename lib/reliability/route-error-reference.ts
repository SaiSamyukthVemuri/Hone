export const NEXT_ERROR_DIGEST_PATTERN = /^([0-9]{1,10})(@E[A-Za-z0-9]{1,16})?$/;

export const MAX_NEXT_ERROR_DIGEST = 4294967295;

export function safeErrorReference(digest: unknown): string | null {
  if (typeof digest !== "string") return null;
  const trimmed = digest.trim();
  const match = NEXT_ERROR_DIGEST_PATTERN.exec(trimmed);
  if (!match) return null;
  const numeric = match[1];
  if (numeric.length > 1 && numeric.startsWith("0")) return null;
  if (Number(numeric) > MAX_NEXT_ERROR_DIGEST) return null;
  return trimmed;
}

export function errorDigest(error: unknown): unknown {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    return (error as { digest?: unknown }).digest;
  } catch {
    return undefined;
  }
}

export function shouldReportRouteErrorFromClient(error: unknown): boolean {
  const digest = errorDigest(error);
  if (typeof digest !== "string") return true;
  return digest.trim().length === 0;
}
