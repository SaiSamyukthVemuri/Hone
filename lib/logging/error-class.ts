const SQLSTATE_RE = /^[0-9A-Z]{5}$/;
const POSTGREST_RE = /^PGRST[0-9]{3}$/;

export function dbErrorCode(error: unknown, internal: readonly string[] = []): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string" && internal.includes(code)) return code;
  return safeDbCode(code);
}

export function dbFailureCode(error: unknown): string {
  const code = dbErrorCode(error);
  if (code !== "unknown") return code;
  const message = typeof error === "object" && error !== null ? (error as { message?: unknown }).message : undefined;
  return message === "TypeError: fetch failed" ? "fetch_failed" : "unknown";
}

export function safeDbCode(code: unknown): string {
  if (typeof code !== "string") return "unknown";
  return SQLSTATE_RE.test(code) || POSTGREST_RE.test(code) ? code : "unknown";
}

export const THROWN_ERROR_CLASSES = [
  "abort",
  "timeout",
  "network",
  "type_error",
  "range_error",
  "syntax_error",
  "error",
  "non_error",
] as const;
export type ThrownErrorClass = (typeof THROWN_ERROR_CLASSES)[number];

const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function codeOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const code = (value as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export function thrownErrorClass(error: unknown): ThrownErrorClass {
  if (typeof error !== "object" || error === null) return "non_error";
  const name = (error as { name?: unknown }).name;
  const isError = error instanceof Error || typeof name === "string";
  if (!isError) return "non_error";

  if (name === "AbortError") return "abort";
  if (name === "TimeoutError") return "timeout";

  const own = codeOf(error);
  const cause = codeOf((error as { cause?: unknown }).cause);
  for (const code of [own, cause]) {
    if (code && TIMEOUT_CODES.has(code)) return "timeout";
  }
  for (const code of [own, cause]) {
    if (code && NETWORK_CODES.has(code)) return "network";
  }

  if (error instanceof TypeError) {
    return /^fetch failed$/i.test(String((error as Error).message)) ? "network" : "type_error";
  }
  if (error instanceof RangeError) return "range_error";
  if (error instanceof SyntaxError) return "syntax_error";
  return "error";
}

export const STRIPE_ERROR_TYPES = [
  "StripeCardError",
  "StripeInvalidRequestError",
  "StripeAPIError",
  "StripeAuthenticationError",
  "StripePermissionError",
  "StripeRateLimitError",
  "StripeConnectionError",
  "StripeSignatureVerificationError",
  "StripeIdempotencyError",
  "StripeInvalidGrantError",
] as const;
const STRIPE_CODE_RE = /^[a-z][a-z0-9_]{1,63}$/;

export function stripeErrorFields(error: unknown): { stripeType?: string; stripeCode?: string } {
  if (typeof error !== "object" || error === null) return {};
  const { type, code } = error as { type?: unknown; code?: unknown };
  const out: { stripeType?: string; stripeCode?: string } = {};
  if (typeof type === "string" && (STRIPE_ERROR_TYPES as readonly string[]).includes(type)) out.stripeType = type;
  if (out.stripeType && typeof code === "string" && STRIPE_CODE_RE.test(code)) out.stripeCode = code;
  return out;
}

const LABEL_RE =
  /^(?=.{3,100}$)(?!.*[0-9a-fA-F]{16})[a-z][a-z0-9_]*(?:\.[a-z0-9_]+|:(?:[a-z0-9_]+|[0-9A-Z]{5}|PGRST[0-9]{3}))*$/;

export function boundedErrorLabel(error: unknown, fallback = "handler_failed"): string {
  if (error instanceof Error && LABEL_RE.test(error.message)) return error.message;
  return `${fallback}:${thrownErrorClass(error)}`;
}

const RESULT_CODE_RE = /^[a-z][a-z0-9_]{1,63}$/;

export function failureCode(error: unknown, result: unknown, fallback = "unknown"): string {
  if (error) return dbErrorCode(error);
  return typeof result === "string" && RESULT_CODE_RE.test(result) ? result : fallback;
}
