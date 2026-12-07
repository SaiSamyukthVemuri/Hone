import "server-only";

export const MIN_BACKOFF_SECONDS = 5;
export const MAX_BACKOFF_SECONDS = 21600;

const BASE_SECONDS = 30;

export type BackoffInput = {
  attempts: number;
  retryAfterSeconds?: number | null;
  rng?: () => number;
};

export function computeBackoff(input: BackoffInput): number {
  if (typeof input.retryAfterSeconds === "number" && Number.isFinite(input.retryAfterSeconds)) {
    return boundBackoff(input.retryAfterSeconds);
  }
  const attempts = Math.max(1, Math.floor(input.attempts));
  const rawWindow = BASE_SECONDS * Math.pow(2, attempts - 1);
  const window = Math.min(MAX_BACKOFF_SECONDS, rawWindow);
  const rand = input.rng ? input.rng() : Math.random();
  const r = Number.isFinite(rand) ? Math.min(0.999999, Math.max(0, rand)) : 0;
  const jittered = window * r;
  return boundBackoff(jittered);
}

export function boundBackoff(n: number): number {
  if (!Number.isFinite(n)) return MAX_BACKOFF_SECONDS;
  const rounded = Math.round(n);
  return Math.min(MAX_BACKOFF_SECONDS, Math.max(MIN_BACKOFF_SECONDS, rounded));
}
