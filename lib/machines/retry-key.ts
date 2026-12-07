const CANONICAL_RETRY_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

export function isCanonicalRetryKey(value: unknown): value is string {
  return typeof value === "string" && CANONICAL_RETRY_KEY.test(value);
}

export const NON_CANONICAL_KEY_MESSAGE = "This save could not be sent safely. Reload the chart and try again. Nothing was saved.";
