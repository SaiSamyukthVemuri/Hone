import "server-only";
import { reconcileLockKey } from "./reconcile-lock";
import { ownershipRedisFromEnv, writeWhileOwned, type OwnershipRedis } from "./upstash";
import type { ReconcileContinuation, ReconcileContinuationStore } from "./reconcile";

const CONT_PREFIX = "gcal_reconcile:cursor:";
const SCHEMA_VERSION = 1;

function contKey(studioId: string): string {
  return `${CONT_PREFIX}${studioId}`;
}

export type ContinuationRedis = Pick<OwnershipRedis, "get" | "eval">;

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

    write: (studioId: string, ownerToken: string, value: ReconcileContinuation) =>
      writeWhileOwned(redis, reconcileLockKey(studioId), ownerToken, contKey(studioId), JSON.stringify({ ...value, schemaVersion: SCHEMA_VERSION })),
    clear: (studioId: string, ownerToken: string) => writeWhileOwned(redis, reconcileLockKey(studioId), ownerToken, contKey(studioId), null),
  };
}

export function createUpstashReconcileContinuationStore(): ReconcileContinuationStore {
  return createReconcileContinuationStore(ownershipRedisFromEnv());
}
