import "server-only";

export type GoogleErrorKind =
  | "success"
  | "token_expired"
  | "invalid_grant"
  | "insufficient_scope"
  | "rate_limited"
  | "not_found"
  | "conflict"
  | "precondition_failed"
  | "permanent_error"
  | "transient"
  | "config_error";

export type GoogleError = {
  kind: GoogleErrorKind;
  status: number | null;
  code: string;
  retryAfterSeconds: number | null;
};

const RATE_LIMIT_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "quotaExceeded",
  "dailyLimitExceeded",
]);
const SCOPE_REASONS = new Set([
  "insufficientPermissions",
  "insufficient_scope",
  "forbidden",
  "accessNotConfigured",
]);

function firstErrorReason(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const err = (body as { error?: unknown }).error;
  if (!err || typeof err !== "object") return null;
  const errors = (err as { errors?: unknown }).errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const r = (errors[0] as { reason?: unknown }).reason;
    if (typeof r === "string") return r;
  }
  const status = (err as { status?: unknown }).status;
  if (typeof status === "string") return status;
  return null;
}

export function parseRetryAfter(
  headerValue: string | null | undefined,
  now: number = Date.now(),
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (!Number.isFinite(secs)) return null;
    return Math.min(21600, Math.max(0, Math.floor(secs)));
  }
  const when = Date.parse(trimmed);
  if (Number.isNaN(when)) return null;
  const deltaMs = when - now;
  if (deltaMs <= 0) return 0;
  return Math.min(21600, Math.floor(deltaMs / 1000));
}

export function classifyGoogleResponse(input: {
  status: number;
  parsedBody: unknown;
  bodyParseFailed?: boolean;
  retryAfterHeader?: string | null;
  now?: number;
}): GoogleError {
  const { status } = input;
  const retryAfterSeconds = parseRetryAfter(input.retryAfterHeader, input.now);

  if (status >= 200 && status < 300) {
    return { kind: "success", status, code: "ok", retryAfterSeconds: null };
  }
  if (input.bodyParseFailed) {
    return { kind: "transient", status, code: `google_http_${status}_malformed`, retryAfterSeconds };
  }
  const reason = firstErrorReason(input.parsedBody);

  if (status === 401) {
    return { kind: "token_expired", status, code: "google_http_401", retryAfterSeconds: null };
  }
  if (status === 403) {
    if (reason && RATE_LIMIT_REASONS.has(reason)) {
      return { kind: "rate_limited", status, code: "google_rate_limited", retryAfterSeconds };
    }
    if (reason && SCOPE_REASONS.has(reason)) {
      return { kind: "insufficient_scope", status, code: "google_insufficient_scope", retryAfterSeconds: null };
    }
    return { kind: "insufficient_scope", status, code: "google_http_403", retryAfterSeconds: null };
  }
  if (status === 404) {
    return { kind: "not_found", status, code: "google_http_404", retryAfterSeconds: null };
  }
  if (status === 410) {
    return { kind: "not_found", status, code: "google_http_410", retryAfterSeconds: null };
  }
  if (status === 409) {
    return { kind: "conflict", status, code: "google_http_409", retryAfterSeconds: null };
  }
  if (status === 412) {
    return { kind: "precondition_failed", status, code: "google_http_412", retryAfterSeconds: null };
  }
  if (status === 429) {
    return { kind: "rate_limited", status, code: "google_http_429", retryAfterSeconds };
  }
  if (status === 408) {
    return { kind: "transient", status, code: "google_http_408", retryAfterSeconds };
  }
  if (status >= 500) {
    return { kind: "transient", status, code: `google_http_${status}`, retryAfterSeconds };
  }
  if (status >= 400) {
    return { kind: "permanent_error", status, code: `google_http_${status}`, retryAfterSeconds: null };
  }
  return { kind: "transient", status, code: `google_http_${status}`, retryAfterSeconds };
}

export function classifyRefreshResponse(input: {
  status: number;
  parsedBody: unknown;
  bodyParseFailed?: boolean;
  retryAfterHeader?: string | null;
  now?: number;
}): GoogleError {
  if (input.status >= 200 && input.status < 300) {
    return { kind: "success", status: input.status, code: "ok", retryAfterSeconds: null };
  }
  if (input.status === 400 && !input.bodyParseFailed) {
    const oauthErr =
      input.parsedBody && typeof input.parsedBody === "object"
        ? (input.parsedBody as { error?: unknown }).error
        : undefined;
    if (oauthErr === "invalid_grant") {
      return { kind: "invalid_grant", status: 400, code: "invalid_grant", retryAfterSeconds: null };
    }
  }
  const e = classifyGoogleResponse(input);
  return e.kind === "permanent_error" ? { ...e, kind: "transient" } : e;
}

export function classifyThrown(err: unknown): GoogleError {
  const name = err && typeof err === "object" ? (err as { name?: unknown }).name : undefined;
  const code = name === "AbortError" ? "network_timeout" : "network_error";
  return { kind: "transient", status: null, code, retryAfterSeconds: null };
}
