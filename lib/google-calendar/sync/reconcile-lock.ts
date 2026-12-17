import "server-only";
import type { ReconcileCoordinator, ReconcileLock } from "./reconcile";
import { createOwnershipLock, ownershipRedisFromEnv, writeWhileOwned, type OwnershipRedis } from "./upstash";

export type LockRedis = OwnershipRedis;

const RECONCILE_LOCK_TTL_SECONDS = 120;

export function reconcileLockKey(studioId: string): string {
  return `gcal_reconcile:lock:${studioId}`;
}

type LockOpts = { ttlSeconds?: number; newToken?: () => string };

export function createReconcileLock(redis: LockRedis | null, opts: LockOpts = {}): ReconcileLock {
  const lock = createOwnershipLock(redis, { ttlSeconds: opts.ttlSeconds ?? RECONCILE_LOCK_TTL_SECONDS, newToken: opts.newToken });
  return {
    acquire: (studioId) => lock.acquire(reconcileLockKey(studioId)),
    release: (studioId, token) => lock.release(reconcileLockKey(studioId), token),
    renew: (studioId, token) => lock.renew(reconcileLockKey(studioId), token),
  };
}

// global studio cursor. It serializes route invocations (so two invocations can
export const RECONCILE_COORDINATOR_LOCK_KEY = "gcal_reconcile:coordinator:lock";
export const RECONCILE_STUDIO_CURSOR_KEY = "gcal_reconcile:studio_cursor";
export const RECONCILE_DEAD_ALERT_LOCK_KEY = "gcal_reconcile:dead_alerts:lock";
export const RECONCILE_DEAD_ALERT_CURSOR_KEY = "gcal_reconcile:dead_alerts:cursor";

export function createReconcileCoordinator(
  redis: LockRedis | null,
  opts: LockOpts & { lockKey?: string; cursorKey?: string } = {},
): ReconcileCoordinator {
  const lock = createOwnershipLock(redis, { ttlSeconds: opts.ttlSeconds ?? RECONCILE_LOCK_TTL_SECONDS, newToken: opts.newToken });
  const K = opts.lockKey ?? RECONCILE_COORDINATOR_LOCK_KEY;
  const C = opts.cursorKey ?? RECONCILE_STUDIO_CURSOR_KEY;
  return {
    acquire: () => lock.acquire(K),
    release: (token) => lock.release(K, token),
    renew: (token) => lock.renew(K, token),
    async readCursor() {
      if (!redis) return { ok: false as const };
      try {
        const raw = await redis.get(C);
        return { ok: true as const, cursor: raw == null ? null : String(raw) };
      } catch {
        return { ok: false as const };
      }
    },
    writeCursor: (token, cursor) => writeWhileOwned(redis, K, token, C, cursor),
  };
}

export function createUpstashReconcileLock(): ReconcileLock {
  return createReconcileLock(ownershipRedisFromEnv());
}

export function createUpstashReconcileCoordinator(): ReconcileCoordinator {
  return createReconcileCoordinator(ownershipRedisFromEnv());
}

export function createUpstashReconcileDeadAlertCoordinator(): ReconcileCoordinator {
  return createReconcileCoordinator(ownershipRedisFromEnv(), {
    lockKey: RECONCILE_DEAD_ALERT_LOCK_KEY,
    cursorKey: RECONCILE_DEAD_ALERT_CURSOR_KEY,
  });
}
