import "server-only";
import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";

// Google Calendar: the ONE Upstash ownership-token mechanism shared by the
// per-studio reconcile lock, the two reconcile coordinators, the reconcile
// continuation, and the token-refresh mutex; plus the fail-open heartbeat record
// both cron routes write. Reuses the Upstash Redis that already backs public rate
// limiting (no migration, no new dependency).
//
// OWNERSHIP-TOKEN SEMANTICS:
//   * acquire = SET key <token> NX EX ttl. "OK" => acquired; null => held by
//     another owner; no backend or a thrown error => unavailable. Callers are
//     FAIL-CLOSED on anything but acquired.
//   * release = a Lua compare-and-DELETE: only the holder of the exact token may
//     delete the key, so a slow owner whose lease already expired can never delete
//     a lock a DIFFERENT owner subsequently acquired. Best-effort: the TTL expires
//     the lease if release fails.
//   * renew = a Lua compare-and-PEXPIRE: extend the lease only while still owned.
//   * writeWhileOwned = a Lua script that sets/deletes a SECOND key only while the
//     lock key still holds the caller's token (atomic ownership-guarded state).
//
// NON-SENSITIVE: keys derive from studio/connection ids only; values are random
// tokens or position/aggregate state. No token, secret, or client data is stored.

// The redis commands the ownership mechanism needs: a tiny seam, trivially mockable.
export type OwnershipRedis = {
  get(key: string): Promise<unknown>;
  set(key: string, value: string, opts: { nx: true; ex: number }): Promise<unknown>;
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
};

// The deployed Upstash client, or null when the env is unconfigured (local/dev).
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

// Release: delete the key ONLY if it still holds our token.
const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
// Renew: extend the TTL (ms) ONLY if we still own it.
const RENEW_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
// KEYS[1] = lock key, KEYS[2] = guarded key, ARGV[1] = token, ARGV[2] = value.
// The write has NO expiry (durable). The delete returns owned regardless of key
// presence (a DEL of an absent key is still "cleared while owned").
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

// An ownership-token lock over an INJECTED redis-like client (tests supply a mock
// or a throwing client). `newToken` is injectable for deterministic tests.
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
        // A backend error is NOT "free to proceed". It is fail-closed.
        return { ok: false, reason: "unavailable" };
      }
    },
    async release(key, token) {
      if (!redis) return;
      try {
        await redis.eval(RELEASE_LUA, [key], [token]);
      } catch {
        // Best-effort: if release fails the TTL still expires the lease.
      }
    },
    async renew(key, token) {
      if (!redis) return false; // cannot confirm ownership -> fail-closed
      try {
        return isOne(await redis.eval(RENEW_LUA, [key], [token, ttlSeconds * 1000]));
      } catch {
        return false;
      }
    },
  };
}

// Set (value) or delete (null) `key` ONLY while `lockKey` still holds `token`.
// Returns whether the mutation happened while owned; false on any failure.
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

// A single overwritten heartbeat key. FAIL-OPEN: `record` never throws and `read`
// returns null when Upstash is unconfigured/unreachable or nothing was recorded.
export function createHeartbeatKey<T extends { at: string }>(key: string, ttlSeconds: number) {
  return {
    async record(heartbeat: T): Promise<void> {
      try {
        const redis = upstashFromEnv();
        if (!redis) return;
        await redis.set(key, heartbeat, { ex: ttlSeconds });
      } catch {
        // A heartbeat write must never break the run it observes.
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
