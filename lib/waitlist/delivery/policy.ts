import { isLocalRefusalCode } from "@/lib/email/send-refusals";
import type { DeliveryKind } from "./log-safety";
export type { DeliveryKind };

export const PROOF_CHALLENGE_TTL_TARGET_MINUTES = 20;

export const MUTATION_CAPABILITY_TTL_CEILING_MINUTES = 30;

export const PROOF_SEND_MAX_DELAY_AFTER_MINT_SECONDS = 60;

export const PROVIDER_IDEMPOTENCY_RETENTION_HOURS = 24;

export type InvitationSendWindow =
  | { eligible: true }
  | {
      eligible: false;
      disposition: "terminal";
      reason: "outside_provider_idempotency_window";
    }
  | {
      eligible: false;
      disposition: "retryable";
      reason: "clock_disagreement";
    };

export function invitationSendWindow(
  issuedAt: Date,
  now: Date,
): InvitationSendWindow {
  const elapsed = now.getTime() - issuedAt.getTime();
  if (!Number.isFinite(elapsed)) {
    return {
      eligible: false,
      disposition: "terminal",
      reason: "outside_provider_idempotency_window",
    };
  }
  if (elapsed < 0) {
    return {
      eligible: false,
      disposition: "retryable",
      reason: "clock_disagreement",
    };
  }
  if (elapsed > PROVIDER_IDEMPOTENCY_RETENTION_HOURS * 3_600_000) {
    return {
      eligible: false,
      disposition: "terminal",
      reason: "outside_provider_idempotency_window",
    };
  }
  return { eligible: true };
}

export const PROOF_RESEND_MIN_INTERVAL_SECONDS = 60;

export const PROOF_MAX_SENDS_PER_INVITATION = 5;

export type ChallengeMailability =
  | { mailable: true }
  | {
      mailable: false;
      reason:
        | "minted_window_exceeds_request"
        | "already_elapsed"
        | "stale_since_mint"
        | "clock_disagreement";
    };

export function challengeMailability(
  issuedAt: Date,
  expiresAt: Date,
  now: Date,
): ChallengeMailability {
  const minted = expiresAt.getTime() - issuedAt.getTime();
  const remaining = expiresAt.getTime() - now.getTime();
  const sinceMint = now.getTime() - issuedAt.getTime();
  if (
    !Number.isFinite(minted) ||
    !Number.isFinite(remaining) ||
    !Number.isFinite(sinceMint)
  ) {
    return { mailable: false, reason: "already_elapsed" };
  }
  if (minted <= 0) return { mailable: false, reason: "already_elapsed" };
  if (minted > PROOF_CHALLENGE_TTL_TARGET_MINUTES * 60_000) {
    return { mailable: false, reason: "minted_window_exceeds_request" };
  }
  if (remaining <= 0) return { mailable: false, reason: "already_elapsed" };
  if (sinceMint < 0) {
    return { mailable: false, reason: "clock_disagreement" };
  }
  if (sinceMint > PROOF_SEND_MAX_DELAY_AFTER_MINT_SECONDS * 1_000) {
    return { mailable: false, reason: "stale_since_mint" };
  }
  return { mailable: true };
}

export function proofWindowMinutes(issuedAt: Date, expiresAt: Date): number {
  const ms = expiresAt.getTime() - issuedAt.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.floor(ms / 60_000);
}

export const MOBILE_VERIFICATION_LIMITS = {
  start: {
    entry: { limit: 3, window: "15 m" },
    ip: { limit: 10, window: "1 h" },
  },
  check: {
    entry: { limit: 8, window: "15 m" },
    ip: { limit: 30, window: "1 h" },
  },
} as const;

export const PROOF_REQUEST_LIMITS = {
  invitation: { limit: 3, window: "15 m" },
  ip: { limit: 10, window: "1 h" },
} as const;

export type TerminalScope = "none" | "challenge" | "invitation";

export type DeliveryRecovery =
  | "none"
  /**
   * NO PROVIDER CALL OCCURRED, so nothing is spent and the SAME event may be
   * attempted again once `now >= issuedAt`. The only current cause is a clock
   * disagreement between the database and the application.
   *
   * This is where the one-shot rule stops applying. That rule exists because a
   * provider attempt consumes the raw token and may leave provider truth
   * ambiguous — neither is true here. Forcing a reissue for harmless pre-send
   * skew would discard a live invitation, and a freshly issued row would meet
   * the same skew, so it is not even a remedy.
   */
  | "retry_same_event_after_clock_catchup"

  /** Proof: mint a NEW challenge under the same, still-valid invitation. */
  | "mint_new_challenge"
  /** Invitation: close/release, re-admit atomically, issue a NEW invitation. */
  | "reissue_invitation";

const RECOVERY_BY_KIND = {
  invitation: "reissue_invitation",
  recipient_proof: "mint_new_challenge",
} as const satisfies Record<DeliveryKind, DeliveryRecovery>;

export function recoveryForKind(kind: DeliveryKind): DeliveryRecovery {
  return RECOVERY_BY_KIND[kind];
}

const TERMINAL_SCOPE_BY_KIND = {
  invitation: "invitation",
  recipient_proof: "challenge",
} as const satisfies Record<DeliveryKind, TerminalScope>;

export function terminalScopeForKind(kind: DeliveryKind): TerminalScope {
  return TERMINAL_SCOPE_BY_KIND[kind];
}

export type DeliveryDisposition = {
  delivered: "yes" | "no" | "unknown";
  sameEventRetryAllowed: boolean;
  recovery: DeliveryRecovery;
  providerAttempted: boolean;
  terminalScope: TerminalScope;
  mayInvalidateChallenge: boolean;
  mayMutateLifecycle: false;
  reason: string;
};

export const PROVIDER_KEY_BOUND_TO_OTHER_BYTES = "invalid_idempotent_request";

export type SendOutcomeShape =
  | { status: "accepted"; messageId: string }
  | { status: "rejected"; code: string | null }
  | { status: "ambiguous"; reason: "timeout" | "concurrent" | "no_message_id" };

export function classifyDelivery(
  outcome: SendOutcomeShape,
  kind: DeliveryKind,
): DeliveryDisposition {
  if (outcome.status === "accepted") {
    return {
      delivered: "yes",
      providerAttempted: true,
      recovery: "none",
      terminalScope: "none",
      sameEventRetryAllowed: false,
      mayInvalidateChallenge: false,
      mayMutateLifecycle: false,
      reason: "accepted",
    };
  }
  if (outcome.status === "ambiguous") {
    return {
      delivered: "unknown",
      providerAttempted: true,
      recovery: recoveryForKind(kind),
      terminalScope: "none",
      sameEventRetryAllowed: false,
      mayInvalidateChallenge: false,
      mayMutateLifecycle: false,
      reason: `ambiguous_${outcome.reason}`,
    };
  }
  if (isLocalRefusalCode(outcome.code)) {
    return {
      delivered: "no",
      providerAttempted: false,
      sameEventRetryAllowed: false,
      recovery: recoveryForKind(kind),
      terminalScope: terminalScopeForKind(kind),
      mayInvalidateChallenge: false,
      mayMutateLifecycle: false,
      reason: `rejected_${outcome.code}`,
    };
  }
  if (outcome.code === PROVIDER_KEY_BOUND_TO_OTHER_BYTES) {
    return {
      delivered: "no",
      providerAttempted: true,
      recovery: recoveryForKind(kind),
      terminalScope: terminalScopeForKind(kind),
      sameEventRetryAllowed: false,
      mayInvalidateChallenge: kind === "recipient_proof",
      mayMutateLifecycle: false,
      reason: `rejected_${PROVIDER_KEY_BOUND_TO_OTHER_BYTES}`,
    };
  }
  return {
    delivered: "no",
    providerAttempted: true,
    recovery: recoveryForKind(kind),
    terminalScope: terminalScopeForKind(kind),
    sameEventRetryAllowed: false,
    mayInvalidateChallenge: kind === "recipient_proof",
    mayMutateLifecycle: false,
    reason: outcome.code ? `rejected_${outcome.code}` : "rejected",
  };
}

export {
  invitationExpiryLabel,
  INVITATION_EXPIRY_TIMEZONE,
} from "@/lib/waitlist/invitation-deadline";

export function invitationIsLive(expiresAt: Date, now: Date): boolean {
  const ms = expiresAt.getTime() - now.getTime();
  if (!Number.isFinite(ms)) return false;
  return ms > 0;
}

export function terminalRefusal(
  reason: string,
  kind: DeliveryKind,
): DeliveryDisposition {
  return {
    delivered: "no",
    providerAttempted: false,
    recovery: recoveryForKind(kind),
    terminalScope: terminalScopeForKind(kind),
    sameEventRetryAllowed: false,
    mayInvalidateChallenge: false,
    mayMutateLifecycle: false,
    reason: `rejected_${reason}`,
  };
}

export function retryableRefusal(reason: string): DeliveryDisposition {
  return {
    delivered: "no",
    providerAttempted: false,
    sameEventRetryAllowed: true,
    recovery: "retry_same_event_after_clock_catchup",
    terminalScope: "none",
    mayInvalidateChallenge: false,
    mayMutateLifecycle: false,
    reason: `rejected_${reason}`,
  };
}
