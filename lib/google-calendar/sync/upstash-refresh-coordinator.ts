import "server-only";
import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import type { RefreshCoordinator } from "./token-manager";

export type RefreshLockRedis = {
  set(key: string, value: string, opts: { nx: true; ex: number }): Promise<unknown>;
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
};

export const GCAL_REFRESH_LOCK_TTL_SECONDS = 120;

const KEY_PREFIX = "gcal_refresh:lock:";

export function refreshLockKey(connectionId: string): string {
  return `${KEY_PREFIX}${connectionId}`;
}

const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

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
  const ttlSeconds = Math.max(1, Math.floor(opts.ttlSeconds ?? GCAL_REFRESH_LOCK_TTL_SECONDS));
  const newToken = opts.newToken ?? (() => randomUUID());

  return {
    async runExclusive<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
      if (!redis) throw new RefreshLockUnavailableError("unavailable");
      const key = refreshLockKey(connectionId);
      const token = newToken();

      let acquired = false;
      try {
        const r = await redis.set(key, token, { nx: true, ex: ttlSeconds });
        if (r !== "OK") throw new RefreshLockUnavailableError("held");
        acquired = true;
      } catch (err) {
        if (err instanceof RefreshLockUnavailableError) throw err;
        throw new RefreshLockUnavailableError("unavailable");
      }

      try {
        return await fn();
      } finally {
        if (acquired) {
          try {
            await redis.eval(RELEASE_LUA, [key], [token]);
          } catch {
            // never let a release failure corrupt the completed callback result
          }
        }
      }
    },
  };
}

function getRefreshLockRedis(): RefreshLockRedis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const client = new Redis({ url, token });
  return {
    set: (key, value, o) => client.set(key, value, o),
    eval: (script, keys, args) => client.eval(script, keys, args),
  };
}

export function createUpstashRefreshCoordinator(): RefreshCoordinator {
  return createRefreshCoordinator(getRefreshLockRedis());
}
