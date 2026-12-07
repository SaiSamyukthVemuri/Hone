import "server-only";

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

export type JobResultCode =
  | "ok"
  | "ok_noop_superseded"
  | "ok_noop_no_active_link"
  | "ok_noop_tombstone_deleted"
  // Retryable (records `retry` with bounded backoff)
  | "retry_transient"
  | "retry_rate_limited"
  | "retry_ineligible"
  // Terminal failures (records `dead`)
  | "terminal_reconnect_required"
  | "terminal_insufficient_scope"
  | "terminal_conflict"
  | "terminal_dead";

const DONE_CODES = new Set<JobResultCode>([
  "ok",
  "ok_noop_superseded",
  "ok_noop_no_active_link",
  "ok_noop_tombstone_deleted",
]);
const RETRY_CODES = new Set<JobResultCode>([
  "retry_transient",
  "retry_rate_limited",
  "retry_ineligible",
]);
const DEAD_CODES = new Set<JobResultCode>([
  "terminal_reconnect_required",
  "terminal_insufficient_scope",
  "terminal_conflict",
  "terminal_dead",
]);

export const ALL_JOB_RESULT_CODES: readonly JobResultCode[] = [
  "ok",
  "ok_noop_superseded",
  "ok_noop_no_active_link",
  "ok_noop_tombstone_deleted",
  "retry_transient",
  "retry_rate_limited",
  "retry_ineligible",
  "terminal_reconnect_required",
  "terminal_insufficient_scope",
  "terminal_conflict",
  "terminal_dead",
];

export type JobResult = {
  code: JobResultCode;
  errorCode?: string;
  retryAfterSeconds?: number;
};

export function isDone(code: JobResultCode): boolean {
  return DONE_CODES.has(code);
}
export function isRetry(code: JobResultCode): boolean {
  return RETRY_CODES.has(code);
}
export function isDead(code: JobResultCode): boolean {
  return DEAD_CODES.has(code);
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
  if (isDone(result.code)) {
    return {
      ok: true,
      errorCode: result.errorCode ? clampCode(result.errorCode) : null,
      errorMessage: null, // never a message on success (no PHI, no noise)
      retryAfterSeconds: null,
    };
  }
  if (isRetry(result.code)) {
    const backoff = boundBackoff(result.retryAfterSeconds ?? fallbackBackoffSeconds);
    return {
      ok: false,
      errorCode: clampCode(result.errorCode ?? result.code),
      errorMessage: null,
      retryAfterSeconds: backoff,
    };
  }
  return {
    ok: false,
    errorCode: clampCode(result.errorCode ?? result.code),
    errorMessage: null,
    retryAfterSeconds: boundBackoff(result.retryAfterSeconds ?? 21600),
  };
}

const MIN_BACKOFF = 5;
const MAX_BACKOFF = 21600;
function boundBackoff(n: number): number {
  if (!Number.isFinite(n)) return MAX_BACKOFF;
  return Math.min(MAX_BACKOFF, Math.max(MIN_BACKOFF, Math.round(n)));
}
function clampCode(code: string): string {
  return code.slice(0, 64);
}
