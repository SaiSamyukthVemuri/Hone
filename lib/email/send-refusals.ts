export const LOCAL_REFUSAL_CODES = [
  "not_configured",
  "invalid_recipient",
  "missing_tenant_scope",
  "missing_event_scope",
  "notice_unavailable",
] as const;

export type LocalRefusalCode = (typeof LOCAL_REFUSAL_CODES)[number];

export type LocalRefusal = { status: "rejected"; code: LocalRefusalCode };

export function localRefusal(code: LocalRefusalCode): LocalRefusal {
  return { status: "rejected", code };
}

export function isLocalRefusalCode(
  code: string | null | undefined,
): code is LocalRefusalCode {
  return (
    typeof code === "string" &&
    (LOCAL_REFUSAL_CODES as readonly string[]).includes(code)
  );
}

export const PROVIDER_REFUSAL_CODES = [
  "invalid_idempotency_key",
  "invalid_idempotent_request",
  "concurrent_idempotent_requests",
  "validation_error",
  "invalid_to_address",
  "missing_required_field",
  "rate_limit_exceeded",
  "unrecognized_provider_error",
] as const;

export type ProviderRefusalCode = (typeof PROVIDER_REFUSAL_CODES)[number];

export type RefusalCode = LocalRefusalCode | ProviderRefusalCode;

export function normalizeProviderRefusalCode(
  raw: string | null | undefined,
): ProviderRefusalCode {
  return typeof raw === "string" &&
    (PROVIDER_REFUSAL_CODES as readonly string[]).includes(raw)
    ? (raw as ProviderRefusalCode)
    : "unrecognized_provider_error";
}

// Constraint: the provider's own names for a request it turned down; application_error and the idempotency conflicts prove nothing.
const PROVEN_REFUSAL_NAMES: ReadonlySet<string> = new Set([
  "validation_error", "missing_required_field", "invalid_to_address", "invalid_from_address", "invalid_attachment",
  "invalid_parameter", "invalid_access", "invalid_region", "missing_api_key", "restricted_api_key", "invalid_api_key",
  "not_found", "method_not_allowed", "security_error", "rate_limit_exceeded", "daily_quota_exceeded", "monthly_quota_exceeded",
]);

export function isProvenProviderRefusal(reply: { data?: unknown; error: { name?: string; statusCode?: number | null } | null }): boolean {
  const { name, statusCode } = reply.error ?? {};
  return reply.data === null && typeof name === "string" && PROVEN_REFUSAL_NAMES.has(name) &&
    typeof statusCode === "number" && statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 409;
}
