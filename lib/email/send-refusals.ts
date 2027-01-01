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
