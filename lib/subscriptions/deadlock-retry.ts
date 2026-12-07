export const DEADLOCK_SQLSTATE = "40P01";

export const TRY_AGAIN_MESSAGE = "That took longer than expected. Please try again.";

export const MAX_DEADLOCK_RETRIES = 2;

export function isDeadlock(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === DEADLOCK_SQLSTATE
  );
}

export function userMessageForDeadlock(error: unknown): string | null {
  return isDeadlock(error) ? TRY_AGAIN_MESSAGE : null;
}

export interface DeadlockRetryOptions {
  maxRetries?: number;
  sleep?: (retry: number) => Promise<void>;
  onRetry?: (retry: number) => void;
}

function retriesFrom(options: DeadlockRetryOptions): number {
  const n = options.maxRetries ?? MAX_DEADLOCK_RETRIES;
  if (!Number.isFinite(n)) return MAX_DEADLOCK_RETRIES;
  return Math.max(0, Math.min(MAX_DEADLOCK_RETRIES, Math.floor(n)));
}

const defaultSleep = (retry: number) => {
  const base = retry === 1 ? 25 : 75;
  const ms = base + Math.floor(Math.random() * (retry === 1 ? 50 : 75));
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
};

export async function retryOnDeadlock<R extends { error: unknown }>(
  command: () => PromiseLike<R>,
  options: DeadlockRetryOptions = {},
): Promise<R> {
  const max = retriesFrom(options);
  let result = await command();
  for (let retry = 1; retry <= max && isDeadlock(result.error); retry++) {
    options.onRetry?.(retry);
    await (options.sleep ?? defaultSleep)(retry);
    result = await command();
  }
  return result;
}

export async function retryThrownDeadlock<T>(
  command: () => PromiseLike<T>,
  options: DeadlockRetryOptions = {},
): Promise<T> {
  const max = retriesFrom(options);
  for (let retry = 1; ; retry++) {
    try {
      return await command();
    } catch (err) {
      if (retry > max || !isDeadlock(err)) throw err;
      options.onRetry?.(retry);
      await (options.sleep ?? defaultSleep)(retry);
    }
  }
}
