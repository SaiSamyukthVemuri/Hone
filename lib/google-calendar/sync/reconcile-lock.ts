import "server-only";
import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import type { LockAcquire, ReconcileCoordinator, ReconcileLock } from "./reconcile";

export type LockRedis = {
  get(key: string): Promise<unknown>;
  set(key: string, value: string, opts: { nx: true; ex: number }): Promise<unknown>;
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
};

export const RECONCILE_LOCK_TTL_SECONDS = 120;

const KEY_PREFIX = "gcal_reconcile:lock:";

export function reconcileLockKey(studioId: string): string {
  return `${KEY_PREFIX}${studioId}`;
}
const lockKey = reconcileLockKey;

const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

export function createReconcileLock(
  redis: LockRedis | null,
  opts: { ttlSeconds?: number; newToken?: () => string } = {},
): ReconcileLock {
  const ttlSeconds = Math.max(1, Math.floor(opts.ttlSeconds ?? RECONCILE_LOCK_TTL_SECONDS));
  const newToken = opts.newToken ?? (() => randomUUID());

  return {
    async acquire(studioId: string): Promise<LockAcquire> {
      if (!redis) return { ok: false, reason: "unavailable" };
      const token = newToken();
      try {
        const r = await redis.set(lockKey(studioId), token, { nx: true, ex: ttlSeconds });
        if (r === "OK") return { ok: true, token };
        return { ok: false, reason: "held" };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },

    async release(studioId: string, token: string): Promise<void> {
      if (!redis) return;
      try {
        await redis.eval(RELEASE_LUA, [lockKey(studioId)], [token]);
      } catch {
        // Best-effort: if release fails the TTL still expires the lease.
      }
    },

    async renew(studioId: string, token: string): Promise<boolean> {
      if (!redis) return false;
      try {
        const r = await redis.eval(RENEW_LUA, [lockKey(studioId)], [token, ttlSeconds * 1000]);
        return r === 1 || r === "1";
      } catch {
        return false;
      }
    },
  };
}

// global studio cursor. It serializes route invocations (so two invocations can
export const RECONCILE_COORDINATOR_LOCK_KEY = "gcal_reconcile:coordinator:lock";
export const RECONCILE_STUDIO_CURSOR_KEY = "gcal_reconcile:studio_cursor";
export const RECONCILE_DEAD_ALERT_LOCK_KEY = "gcal_reconcile:dead_alerts:lock";
export const RECONCILE_DEAD_ALERT_CURSOR_KEY = "gcal_reconcile:dead_alerts:cursor";

const CURSOR_WRITE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[2], ARGV[2]); return 1 else return 0 end";
const CURSOR_CLEAR_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[2]); return 1 else return 0 end";

export function createReconcileCoordinator(
  redis: LockRedis | null,
  opts: { ttlSeconds?: number; newToken?: () => string; lockKey?: string; cursorKey?: string } = {},
): ReconcileCoordinator {
  const ttlSeconds = Math.max(1, Math.floor(opts.ttlSeconds ?? RECONCILE_LOCK_TTL_SECONDS));
  const newToken = opts.newToken ?? (() => randomUUID());
  const K = opts.lockKey ?? RECONCILE_COORDINATOR_LOCK_KEY;
  const C = opts.cursorKey ?? RECONCILE_STUDIO_CURSOR_KEY;

  return {
    async acquire() {
      if (!redis) return { ok: false as const, reason: "unavailable" as const };
      const token = newToken();
      try {
        const r = await redis.set(K, token, { nx: true, ex: ttlSeconds });
        if (r === "OK") return { ok: true as const, token };
        return { ok: false as const, reason: "held" as const };
      } catch {
        return { ok: false as const, reason: "unavailable" as const };
      }
    },
    async release(token: string) {
      if (!redis) return;
      try {
        await redis.eval(RELEASE_LUA, [K], [token]);
      } catch {
        // Best-effort; the TTL expires the lease.
      }
    },
    async renew(token: string) {
      if (!redis) return false;
      try {
        const r = await redis.eval(RENEW_LUA, [K], [token, ttlSeconds * 1000]);
        return r === 1 || r === "1";
      } catch {
        return false;
      }
    },
    async readCursor() {
      if (!redis) return { ok: false as const };
      try {
        const raw = await redis.get(C);
        return { ok: true as const, cursor: raw == null ? null : String(raw) };
      } catch {
        return { ok: false as const };
      }
    },
    async writeCursor(token: string, cursor: string | null) {
      if (!redis) return false;
      try {
        if (cursor === null) {
          const r = await redis.eval(CURSOR_CLEAR_LUA, [K, C], [token]);
          return r === 1 || r === "1";
        }
        const r = await redis.eval(CURSOR_WRITE_LUA, [K, C], [token, cursor]);
        return r === 1 || r === "1";
      } catch {
        return false;
      }
    },
  };
}

function getLockRedis(): LockRedis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const client = new Redis({ url, token });
  return {
    get: (key) => client.get(key),
    set: (key, value, o) => client.set(key, value, o),
    eval: (script, keys, args) => client.eval(script, keys, args),
  };
}

export function createUpstashReconcileLock(): ReconcileLock {
  return createReconcileLock(getLockRedis());
}

export function createUpstashReconcileCoordinator(): ReconcileCoordinator {
  return createReconcileCoordinator(getLockRedis());
}

export function createUpstashReconcileDeadAlertCoordinator(): ReconcileCoordinator {
  return createReconcileCoordinator(getLockRedis(), {
    lockKey: RECONCILE_DEAD_ALERT_LOCK_KEY,
    cursorKey: RECONCILE_DEAD_ALERT_CURSOR_KEY,
  });
}
