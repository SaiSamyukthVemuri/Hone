import "server-only";
import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";

export type OwnershipRedis = {
  get(key: string): Promise<unknown>;
  set(key: string, value: string, opts: { nx: true; ex: number }): Promise<unknown>;
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
};

export function upstashFromEnv(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? new Redis({ url, token }) : null;
}

export function ownershipRedisFromEnv(): OwnershipRedis | null {
  const client = upstashFromEnv();
  if (!client) return null;
  return {
    get: (key) => client.get(key),
    set: (key, value, o) => client.set(key, value, o),
    eval: (script, keys, args) => client.eval(script, keys, args),
  };
}

const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
const GUARDED_SET_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[2], ARGV[2]); return 1 else return 0 end";
const GUARDED_DEL_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[2]); return 1 else return 0 end";

const isOne = (r: unknown) => r === 1 || r === "1";

export type LockAcquire = { ok: true; token: string } | { ok: false; reason: "held" | "unavailable" };

export type OwnershipLock = {
  acquire(key: string): Promise<LockAcquire>;
  release(key: string, token: string): Promise<void>;
  renew(key: string, token: string): Promise<boolean>;
};

export function createOwnershipLock(
  redis: Pick<OwnershipRedis, "set" | "eval"> | null,
  opts: { ttlSeconds: number; newToken?: () => string },
): OwnershipLock {
  const ttlSeconds = Math.max(1, Math.floor(opts.ttlSeconds));
  const newToken = opts.newToken ?? (() => randomUUID());
  return {
    async acquire(key) {
      if (!redis) return { ok: false, reason: "unavailable" };
      const token = newToken();
      try {
        const r = await redis.set(key, token, { nx: true, ex: ttlSeconds });
        return r === "OK" ? { ok: true, token } : { ok: false, reason: "held" };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },
    async release(key, token) {
      if (!redis) return;
      try {
        await redis.eval(RELEASE_LUA, [key], [token]);
      } catch {
      }
    },
    async renew(key, token) {
      if (!redis) return false;
      try {
        return isOne(await redis.eval(RENEW_LUA, [key], [token, ttlSeconds * 1000]));
      } catch {
        return false;
      }
    },
  };
}

export async function writeWhileOwned(
  redis: Pick<OwnershipRedis, "eval"> | null,
  lockKey: string,
  token: string,
  key: string,
  value: string | null,
): Promise<boolean> {
  if (!redis) return false;
  try {
    const r =
      value === null
        ? await redis.eval(GUARDED_DEL_LUA, [lockKey, key], [token])
        : await redis.eval(GUARDED_SET_LUA, [lockKey, key], [token, value]);
    return isOne(r);
  } catch {
    return false;
  }
}

export function createHeartbeatKey<T extends { at: string }>(key: string, ttlSeconds: number) {
  return {
    async record(heartbeat: T): Promise<void> {
      try {
        const redis = upstashFromEnv();
        if (!redis) return;
        await redis.set(key, heartbeat, { ex: ttlSeconds });
      } catch {
      }
    },
    async read(): Promise<T | null> {
      try {
        const redis = upstashFromEnv();
        if (!redis) return null;
        const raw = await redis.get<T | string>(key);
        if (!raw) return null;
        const hb = typeof raw === "string" ? (JSON.parse(raw) as T) : raw;
        return hb && typeof hb.at === "string" ? hb : null;
      } catch {
        return null;
      }
    },
  };
}
