import "server-only";
import { Redis } from "@upstash/redis";
import { reconcileLockKey } from "./reconcile-lock";
import type { ReconcileContinuation, ReconcileContinuationStore } from "./reconcile";

const CONT_PREFIX = "gcal_reconcile:cursor:";
const SCHEMA_VERSION = 1;

function contKey(studioId: string): string {
  return `${CONT_PREFIX}${studioId}`;
}

const WRITE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[2], ARGV[2]); return 1 else return 0 end";
const CLEAR_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[2]); return 1 else return 0 end";

export type ContinuationRedis = {
  get(key: string): Promise<unknown>;
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
};

function isValid(v: unknown): v is ReconcileContinuation {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  if (c.schemaVersion !== undefined && c.schemaVersion !== SCHEMA_VERSION) return false;
  return (
    typeof c.snapshotStartedAtIso === "string" &&
    typeof c.activationStartedAtIso === "string" &&
    (c.pass === "appointments" || c.pass === "links") &&
    (c.cursor === null || typeof c.cursor === "string")
  );
}

export function createReconcileContinuationStore(redis: ContinuationRedis | null): ReconcileContinuationStore {
  return {
    async read(studioId: string) {
      if (!redis) return { ok: false as const };
      try {
        const raw = await redis.get(contKey(studioId));
        if (raw == null) return { ok: true as const, value: null };
        const parsed = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
        return { ok: true as const, value: isValid(parsed) ? parsed : null };
      } catch {
        return { ok: false as const };
      }
    },

    async write(studioId: string, ownerToken: string, value: ReconcileContinuation) {
      if (!redis) return false;
      try {
        const payload = JSON.stringify({ ...value, schemaVersion: SCHEMA_VERSION });
        const r = await redis.eval(WRITE_LUA, [reconcileLockKey(studioId), contKey(studioId)], [ownerToken, payload]);
        return r === 1 || r === "1";
      } catch {
        return false;
      }
    },

    async clear(studioId: string, ownerToken: string) {
      if (!redis) return false;
      try {
        const r = await redis.eval(CLEAR_LUA, [reconcileLockKey(studioId), contKey(studioId)], [ownerToken]);
        return r === 1 || r === "1";
      } catch {
        return false;
      }
    },
  };
}

function getContinuationRedis(): ContinuationRedis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const client = new Redis({ url, token });
  return {
    get: (k) => client.get(k),
    eval: (script, keys, args) => client.eval(script, keys, args),
  };
}

export function createUpstashReconcileContinuationStore(): ReconcileContinuationStore {
  return createReconcileContinuationStore(getContinuationRedis());
}
