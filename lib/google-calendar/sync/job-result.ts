import "server-only";
import { boundBackoff, MAX_BACKOFF_SECONDS } from "./backoff";

export type ClaimedJob = {
  id: string;
  studioId: string;
  connectionId: string;
  opType: "event.create" | "event.update" | "event.delete" | "full.resync";
  honeEntityType: "appointment" | "timed_block" | null;
  honeEntityId: string | null;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  attempts: number;
  maxAttempts: number;
  claimToken: string;
  leaseExpiresAt: string;
  priority: number;
};

const DISPOSITION = {
  ok: "done",
  ok_noop_superseded: "done",
  ok_noop_no_active_link: "done",
  ok_noop_tombstone_deleted: "done",
  retry_transient: "retry",
  retry_rate_limited: "retry",
  retry_ineligible: "retry",
  terminal_reconnect_required: "dead",
  terminal_insufficient_scope: "dead",
  terminal_conflict: "dead",
  terminal_dead: "dead",
} as const satisfies Record<string, "done" | "retry" | "dead">;

export type JobResultCode = keyof typeof DISPOSITION;

export const ALL_JOB_RESULT_CODES = Object.keys(DISPOSITION) as readonly JobResultCode[];

export type JobResult = {
  code: JobResultCode;
  errorCode?: string;
  retryAfterSeconds?: number;
};

export function isDone(code: JobResultCode): boolean {
  return DISPOSITION[code] === "done";
}
export function isRetry(code: JobResultCode): boolean {
  return DISPOSITION[code] === "retry";
}
export function isDead(code: JobResultCode): boolean {
  return DISPOSITION[code] === "dead";
}

export type ResultRpcParams = {
  ok: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  retryAfterSeconds: number | null;
};

export function resultToRpcParams(
  result: JobResult,
  fallbackBackoffSeconds: number,
): ResultRpcParams {
  const clampCode = (code: string) => code.slice(0, 64);
  if (isDone(result.code)) {
    return {
      ok: true,
      errorCode: result.errorCode ? clampCode(result.errorCode) : null,
      errorMessage: null,
      retryAfterSeconds: null,
    };
  }
  const fallback = isRetry(result.code) ? fallbackBackoffSeconds : MAX_BACKOFF_SECONDS;
  return {
    ok: false,
    errorCode: clampCode(result.errorCode ?? result.code),
    errorMessage: null,
    retryAfterSeconds: boundBackoff(result.retryAfterSeconds ?? fallback),
  };
}
