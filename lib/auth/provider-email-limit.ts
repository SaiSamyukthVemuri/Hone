import { after } from "next/server";
import { safeLog } from "@/lib/logging/safe-log";
import { recordOpsAlert } from "@/lib/ops/alerts";

export type ProviderAuthError = { message: string; status?: number; code?: string };
export type ProviderEmailLimitKind = "address_cooldown" | "project_email_cap";

export const PROVIDER_EMAIL_LIMIT_EVENT = "auth_provider_email_limited";
export const PROVIDER_EMAIL_CAP_ALERT_EVENT = "auth_email_send_cap_reached";
export const PROVIDER_EMAIL_CAP_ALERT_INTERVAL_MS = 5 * 60_000;

let lastCapAlertAt = 0;

export function resetProviderEmailCapAlertThrottle(): void {
  lastCapAlertAt = 0;
}

export function isProviderEmailLimit(error: ProviderAuthError): boolean {
  return (
    error.status === 429 ||
    /rate_limit/i.test(error.code ?? "") ||
    /rate limit|only request this after/i.test(error.message)
  );
}

export function providerEmailLimitKind(error: ProviderAuthError): ProviderEmailLimitKind {
  return /only request this after|for security purposes/i.test(error.message) ? "address_cooldown" : "project_email_cap";
}

export function reportProviderEmailLimit(error: ProviderAuthError, route: string): ProviderEmailLimitKind {
  const kind = providerEmailLimitKind(error);
  const code = typeof error.code === "string" && /^[a-z_]{1,64}$/.test(error.code) ? error.code : null;
  const status = typeof error.status === "number" ? error.status : null;
  const payload = JSON.stringify({ event: PROVIDER_EMAIL_LIMIT_EVENT, kind, route, status, code, timestamp: new Date().toISOString() });
  if (kind === "project_email_cap") safeLog.error(payload);
  else safeLog.warn(payload);

  if (kind === "project_email_cap") {
    const now = Date.now();
    if (now - lastCapAlertAt >= PROVIDER_EMAIL_CAP_ALERT_INTERVAL_MS) {
      lastCapAlertAt = now;
      after(() =>
        recordOpsAlert({
          severity: "warning",
          event: PROVIDER_EMAIL_CAP_ALERT_EVENT,
          message: "The auth provider refused to send a sign-in email because the project email limit is reached. Users are told to check their email but receive nothing.",
          route,
          safeDetails: { kind, status, code },
        }).catch(() => undefined),
      );
    }
  }
  return kind;
}
