import { after } from "next/server";
import { safeLog } from "@/lib/logging/safe-log";
import { recordOpsAlert } from "@/lib/ops/alerts";

export type ProviderAuthError = { message: string; status?: number; code?: string };
export type ProviderEmailLimitKind = "address_cooldown" | "project_email_cap" | "provider_request_rate";

export const PROVIDER_EMAIL_LIMIT_EVENT = "auth_provider_email_limited";
export const PROVIDER_EMAIL_CAP_ALERT_EVENT = "auth_email_send_cap_reached";
export const PROVIDER_REQUEST_RATE_ALERT_EVENT = "auth_provider_request_rate_limited";
export const NEW_ACCOUNT_REFUSED_ALERT_EVENT = "signup_new_account_refused";
export const AUTH_EMAIL_NOT_SENT_ALERT_EVENT = "auth_email_not_sent";
export const BOT_CHECK_OFF_ALERT_EVENT = "signup_bot_check_not_enforced";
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

const lastAlertAt = { project_email_cap: 0, provider_request_rate: 0, new_account_refused: 0, email_not_sent: 0, bot_check_off: 0 };

export function resetProviderEmailCapAlertThrottle(): void {
  lastAlertAt.project_email_cap = 0;
  lastAlertAt.provider_request_rate = 0;
  lastAlertAt.new_account_refused = 0;
  lastAlertAt.email_not_sent = 0;
  lastAlertAt.bot_check_off = 0;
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

function alertOnce(kind: "new_account_refused" | "email_not_sent" | "bot_check_off", event: string, route: string, message: string): void {
  safeLog.error(JSON.stringify({ event, route, timestamp: new Date().toISOString() }));
  const now = Date.now();
  if (now - lastAlertAt[kind] < PROVIDER_EMAIL_CAP_ALERT_INTERVAL_MS) return;
  lastAlertAt[kind] = now;
  after(() => recordOpsAlert({ severity: "critical", event, message, route }).catch(() => undefined));
}

// Constraint: the buyer is told a code was sent, so only this alert shows that Supabase refuses new accounts.
export function reportNewAccountRefused(route: string): void {
  alertOnce("new_account_refused", NEW_ACCOUNT_REFUSED_ALERT_EVENT, route,
    "Somebody who may buy a Hone plan asked for a sign-in code, and Supabase refused to make the account. They were told to check their email but receive nothing. In Supabase look at Authentication, Hooks (before user created) and at \"Allow new users to sign up\".");
}

export function reportAuthEmailNotSent(error: ProviderAuthError, route: string): void {
  if (typeof error.status === "number" && error.status < 500) return;
  alertOnce("email_not_sent", AUTH_EMAIL_NOT_SENT_ALERT_EVENT, route,
    "Supabase could not send a sign-in email, so nobody may be able to sign in. The page asked the person to try again. Look at the Resend status page and at Resend, Logs, then at Supabase, Authentication, Emails, SMTP settings. If the bot check is on, look at the Cloudflare status page too.");
}

export function reportBotCheckNotEnforced(route: string): void {
  alertOnce("bot_check_off", BOT_CHECK_OFF_ALERT_EVENT, route,
    "Public sign-up is on, but Supabase accepts requests without the bot check, so Hone gives new buyers no code. In Supabase turn on Authentication, Attack Protection, captcha with Turnstile and its secret key.");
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
