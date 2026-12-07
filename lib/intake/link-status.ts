import { INTAKE_LINK_TTL_DAYS } from "./queries";

const DAY_MS = 24 * 60 * 60 * 1000;
export const INTAKE_LINK_CLOSE_TO_EXPIRY_DAYS = 3;

export type IntakeLinkStatusState = "healthy" | "closeToExpiry" | "expired";

export type IntakeLinkButtonLabel =
  | "Resend intake link"
  | "Resend again"
  | "Send fresh link";

export type IntakeLinkStatus = {
  state: IntakeLinkStatusState;
  expiresAt: string;
  daysLeft: number;
  lastSentAt: string | null;
  sendCount: number;
  usingFallback: boolean;
  buttonLabel: IntakeLinkButtonLabel;
};

type IntakeLinkFields = {
  started_at: string;
  intake_link_last_sent_at: string | null;
  intake_link_expires_at: string | null;
  intake_link_send_count: number | null;
};

export function computeIntakeLinkStatus(
  intake: IntakeLinkFields,
  nowMs: number,
): IntakeLinkStatus {
  const stored = intake.intake_link_expires_at;
  const usingFallback = !stored;
  const expiresMs = stored
    ? new Date(stored).getTime()
    : new Date(intake.started_at).getTime() + INTAKE_LINK_TTL_DAYS * DAY_MS;

  const daysLeft = Math.ceil((expiresMs - nowMs) / DAY_MS);
  const expired = expiresMs <= nowMs;
  const closeToExpiry =
    !expired && daysLeft <= INTAKE_LINK_CLOSE_TO_EXPIRY_DAYS;
  const state: IntakeLinkStatusState = expired
    ? "expired"
    : closeToExpiry
      ? "closeToExpiry"
      : "healthy";

  const sendCount = intake.intake_link_send_count ?? 0;
  const buttonLabel: IntakeLinkButtonLabel =
    expired || closeToExpiry
      ? "Send fresh link"
      : sendCount >= 2
        ? "Resend again"
        : "Resend intake link";

  return {
    state,
    expiresAt: new Date(expiresMs).toISOString(),
    daysLeft,
    lastSentAt: intake.intake_link_last_sent_at,
    sendCount,
    usingFallback,
    buttonLabel,
  };
}
