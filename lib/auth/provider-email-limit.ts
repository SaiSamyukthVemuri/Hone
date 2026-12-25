import { after } from "next/server";
import { safeLog } from "@/lib/logging/safe-log";
import { recordOpsAlert } from "@/lib/ops/alerts";

export type ProviderAuthError = { message: string; status?: number; code?: string };
export type ProviderEmailLimitKind = "address_cooldown" | "project_email_cap" | "provider_request_rate";

export const PROVIDER_EMAIL_LIMIT_EVENT = "auth_provider_email_limited";
export const PROVIDER_EMAIL_CAP_ALERT_EVENT = "auth_email_send_cap_reached";
export const PROVIDER_REQUEST_RATE_ALERT_EVENT = "auth_provider_request_rate_limited";
export const NEW_ACCOUNT_REFUSED_ALERT_EVENT = "signup_new_account_refused";
export const PROVIDER_EMAIL_CAP_ALERT_INTERVAL_MS = 5 * 60_000;

const ALERTS: Record<Exclude<ProviderEmailLimitKind, "address_cooldown">, { event: string; message: string }> = {
  project_email_cap: {
    event: PROVIDER_EMAIL_CAP_ALERT_EVENT,
    message:
      "The auth provider refused to send a sign-in email because the project email limit is reached. Users are told to check their email but receive nothing.",
  },
  provider_request_rate: {
    event: PROVIDER_REQUEST_RATE_ALERT_EVENT,
    message:
      "The auth provider refused a sign-in request because its request rate limit is reached; no email was sent. Users are told to check their email but receive nothing.",
  },
};

const lastAlertAt = { project_email_cap: 0, provider_request_rate: 0, new_account_refused: 0 };

export function resetProviderEmailCapAlertThrottle(): void {
  lastAlertAt.project_email_cap = 0;
  lastAlertAt.provider_request_rate = 0;
  lastAlertAt.new_account_refused = 0;
}

export function isProviderEmailLimit(error: ProviderAuthError): boolean {
  return (
    error.status === 429 ||
    /rate_limit/i.test(error.code ?? "") ||
    /rate limit|only request this after/i.test(error.message)
  );
}

// Constraint: over_email_send_rate_limit is both the address cooldown and the email cap; the message decides.
export function providerEmailLimitKind(error: ProviderAuthError): ProviderEmailLimitKind {
  if (/only request this after|for security purposes/i.test(error.message)) return "address_cooldown";
  if (error.code === "over_email_send_rate_limit" || /email rate limit/i.test(error.message)) return "project_email_cap";
  return "provider_request_rate";
}

// Constraint: the buyer is told a code was sent, so only this alert shows that Supabase refuses new accounts.
export function reportNewAccountRefused(route: string): void {
  safeLog.error(JSON.stringify({ event: NEW_ACCOUNT_REFUSED_ALERT_EVENT, route, timestamp: new Date().toISOString() }));
  const now = Date.now();
  if (now - lastAlertAt.new_account_refused < PROVIDER_EMAIL_CAP_ALERT_INTERVAL_MS) return;
  lastAlertAt.new_account_refused = now;
  after(() =>
    recordOpsAlert({
      severity: "critical",
      event: NEW_ACCOUNT_REFUSED_ALERT_EVENT,
      message:
        "Somebody who may buy a Hone plan asked for a sign-in code, and Supabase refused to make the account. They were told to check their email but receive nothing. In Supabase look at Authentication, Hooks (before user created) and at \"Allow new users to sign up\".",
      route,
    }).catch(() => undefined),
  );
}

export function reportProviderEmailLimit(error: ProviderAuthError, route: string): ProviderEmailLimitKind {
  const kind = providerEmailLimitKind(error);
  const code = typeof error.code === "string" && /^[a-z_]{1,64}$/.test(error.code) ? error.code : null;
  const status = typeof error.status === "number" ? error.status : null;
  const payload = JSON.stringify({ event: PROVIDER_EMAIL_LIMIT_EVENT, kind, route, status, code, timestamp: new Date().toISOString() });
  if (kind === "address_cooldown") {
    safeLog.warn(payload);
    return kind;
  }
  safeLog.error(payload);

  const alert = ALERTS[kind];
  const now = Date.now();
  if (now - lastAlertAt[kind] >= PROVIDER_EMAIL_CAP_ALERT_INTERVAL_MS) {
    lastAlertAt[kind] = now;
    after(() =>
      recordOpsAlert({
        severity: "warning",
        event: alert.event,
        message: alert.message,
        route,
        safeDetails: { kind, status, code },
      }).catch(() => undefined),
    );
  }
  return kind;
}
