export const LEAD_ALERT_MAX_ATTEMPTS = 5;

export const LEAD_ALERT_STATUSES = ["pending", "sending", "accepted", "failed"] as const;
export type LeadAlertStatus = (typeof LEAD_ALERT_STATUSES)[number];

export const LEAD_ALERT_CONFIG_CODES = [
  "recipient_not_configured",
  "recipient_not_allowlisted",
  "transport_not_configured",
  "app_origin_not_configured",
] as const;
export type LeadAlertConfigCode = (typeof LEAD_ALERT_CONFIG_CODES)[number];

export const LEAD_ALERT_ERROR_CODES = [
  ...LEAD_ALERT_CONFIG_CODES,
  "provider_rejected",
  "provider_unavailable",
  "provider_timeout",
  "provider_exception",
  "render_failed",
  "recipient_changed",
  "lease_expired",
  "expired",
] as const;
export type LeadAlertErrorCode = (typeof LEAD_ALERT_ERROR_CODES)[number];

const REASON: Record<LeadAlertErrorCode, string> = {
  recipient_not_configured: "No alert recipients are configured (LEAD_ALERT_RECIPIENTS).",
  recipient_not_allowlisted:
    "LEAD_ALERT_RECIPIENTS is not a valid list: every entry must be one plain address, with at most 5 entries.",
  transport_not_configured: "The email provider is not configured (RESEND_API_KEY).",
  app_origin_not_configured:
    "The console link cannot be built: NEXT_PUBLIC_APP_ORIGIN is not set.",
  provider_rejected: "The email provider refused the message.",
  provider_unavailable: "The email provider was unavailable.",
  provider_timeout: "The email provider did not answer in time.",
  provider_exception: "The email provider gave no usable answer.",
  render_failed: "The alert email could not be composed.",
  recipient_changed:
    "The alert recipients (LEAD_ALERT_RECIPIENTS) changed after the first attempt, so a retry could not repeat it. The lead is saved.",
  lease_expired: "A send attempt stopped before it finished.",
  expired: "It was not sent within its automatic retry window. The lead is saved.",
};

export function isLeadAlertConfigCode(code: unknown): code is LeadAlertConfigCode {
  return (
    typeof code === "string" &&
    (LEAD_ALERT_CONFIG_CODES as readonly string[]).includes(code)
  );
}

export function leadAlertReason(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  return (REASON as Record<string, string | undefined>)[code] ?? null;
}

export type PlatformLeadKind = "demo_request" | "early_access";

export function leadDetailPath(_kind: PlatformLeadKind, _leadId: string): string {
  return "/admin/leads";
}

export type LeadAlertSummary = {
  status: LeadAlertStatus;
  attempt_count: number;
  last_error_code: string | null;
  operator_received_at?: string | null;
};

export type LeadAlertBadge = {
  tone: "ok" | "waiting" | "problem" | "none";
  label: string;
  detail: string | null;
};

export function describeLeadAlert(alert: LeadAlertSummary | null): LeadAlertBadge {
  if (!alert) {
    return {
      tone: "none",
      label: "No alert",
      detail: "Saved before lead alerts existed, or not through the form.",
    };
  }
  const reason = leadAlertReason(alert.last_error_code);
  switch (alert.status) {
    case "accepted":
      if (alert.operator_received_at) {
        return { tone: "ok", label: "Receipt confirmed", detail: "An operator confirmed receipt. No new email was sent." };
      }
      return {
        tone: "ok",
        label: "Alert accepted",
        detail: "The email provider accepted it. Inbox delivery is not confirmed.",
      };
    case "sending":
      return {
        tone: "waiting",
        label: `Sending (attempt ${alert.attempt_count} of ${LEAD_ALERT_MAX_ATTEMPTS})`,
        detail: null,
      };
    case "failed":
      return { tone: "problem", label: "Alert failed", detail: reason };
    case "pending":
      if (isLeadAlertConfigCode(alert.last_error_code)) {
        return { tone: "problem", label: "Alert not sent", detail: reason };
      }
      if (alert.attempt_count > 0) {
        return {
          tone: "waiting",
          label: `Retrying (${alert.attempt_count} of ${LEAD_ALERT_MAX_ATTEMPTS} attempts used)`,
          detail: reason,
        };
      }
      return { tone: "waiting", label: "Alert waiting to send", detail: null };
  }
}

export const LEAD_ALERT_KNOWN_UNSENT_CODES = ["provider_rejected", "recipient_changed", "render_failed"] as const;

export function leadAlertMayHaveBeenSent(code: string | null | undefined, attempts: number, providerError?: string | null): boolean {
  if (attempts > 1 || providerError === "invalid_idempotent_request") return true;
  if (code && (LEAD_ALERT_KNOWN_UNSENT_CODES as readonly string[]).includes(code)) return false;
  if (code === "expired" && attempts === 0) return false;
  return true;
}
