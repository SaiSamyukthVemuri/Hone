import "server-only";
import type { RefreshCoordinator } from "./token-manager";
import { createOwnershipLock, ownershipRedisFromEnv, type OwnershipRedis } from "./upstash";

export type RefreshLockRedis = Pick<OwnershipRedis, "set" | "eval">;

export const GCAL_REFRESH_LOCK_TTL_SECONDS = 120;

export function refreshLockKey(connectionId: string): string {
  return `gcal_refresh:lock:${connectionId}`;
}

export class RefreshLockUnavailableError extends Error {
  readonly reason: "unavailable" | "held";
  constructor(reason: "unavailable" | "held") {
    super(`refresh lock ${reason}`);
    this.name = "RefreshLockUnavailableError";
    this.reason = reason;
  }
}

export function createRefreshCoordinator(
  redis: RefreshLockRedis | null,
  opts: { ttlSeconds?: number; newToken?: () => string } = {},
): RefreshCoordinator {
  const lock = createOwnershipLock(redis, { ttlSeconds: opts.ttlSeconds ?? GCAL_REFRESH_LOCK_TTL_SECONDS, newToken: opts.newToken });

  return {
    async runExclusive<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
      const key = refreshLockKey(connectionId);
      const acquired = await lock.acquire(key);
      if (!acquired.ok) throw new RefreshLockUnavailableError(acquired.reason);
      try {
        return await fn();
      } finally {
        await lock.release(key, acquired.token);
      }
    },
  };
}

export function createUpstashRefreshCoordinator(): RefreshCoordinator {
  return createRefreshCoordinator(ownershipRedisFromEnv());
}
