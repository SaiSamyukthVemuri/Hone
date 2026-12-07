import "server-only";
import type { ReconcileCoordinator, ReconcileLock } from "./reconcile";
import { createOwnershipLock, ownershipRedisFromEnv, writeWhileOwned, type OwnershipRedis } from "./upstash";

// Google Calendar: Phase B2.3-b: a REAL cross-process, per-studio reconciliation
// lock backed by the Upstash Redis that already powers public rate limiting and
// the reminder heartbeat (no new infrastructure, no migration).
//
// WHY A DISTRIBUTED LOCK (and not pg advisory / an in-memory guard):
//   * The reconcile route runs on serverless Vercel functions through the
//     service-role PostgREST client. There is NO pooled Postgres connection held
//     across the sweep, so `pg_advisory_xact_lock` cannot span the protected work.
//     An in-memory mutex only guards a single process and two concurrent
//     invocations would both sweep. A Redis ownership-token lock is the correct
//     cross-process primitive here.
//
// OWNERSHIP-TOKEN SEMANTICS live in ./upstash (acquire = SET NX EX; release /
// renew / cursor writes = Lua compare-token scripts). A held lock skips that studio.
//
// FAIL-CLOSED (the critical distinction from the fail-OPEN heartbeat/metrics):
//   * If Upstash is unconfigured, unreachable, or throws on acquire, `acquire`
//     returns { ok:false, reason:'unavailable' }. The caller then SKIPS that
//     studio: it NEVER runs an unlocked sweep. A missing lock backend degrades to
//     "did not reconcile", never to "reconciled without mutual exclusion".
//   * A booking / appointment mutation is NEVER affected: the lock lives entirely
//     inside the reconcile cron path, not on any write path.
//
// NON-SENSITIVE: the lock key is derived solely from the studio id; the value is a
// random token. No client identity, appointment content, Google id, or secret is
// ever stored.

// The redis commands the lock + coordinator + continuation need (see ./upstash).
export type LockRedis = OwnershipRedis;

// Default TTL must safely exceed the processing time of a SINGLE page/batch; the
// sweep renews between pages, so a long studio never runs past the lease.
const RECONCILE_LOCK_TTL_SECONDS = 120;

// Exported so the continuation store can reference the EXACT per-studio lock key in
// its atomic ownership-guarded write/clear (the Lua script checks this key's token).
export function reconcileLockKey(studioId: string): string {
  return `gcal_reconcile:lock:${studioId}`;
}

type LockOpts = { ttlSeconds?: number; newToken?: () => string };

// Build a lock over an INJECTED redis-like client (used by tests to supply a mock
// or a throwing client). No backend -> acquire is fail-CLOSED (never sweep unlocked).
export function createReconcileLock(redis: LockRedis | null, opts: LockOpts = {}): ReconcileLock {
  const lock = createOwnershipLock(redis, { ttlSeconds: opts.ttlSeconds ?? RECONCILE_LOCK_TTL_SECONDS, newToken: opts.newToken });
  return {
    acquire: (studioId) => lock.acquire(reconcileLockKey(studioId)),
    release: (studioId, token) => lock.release(reconcileLockKey(studioId), token),
    renew: (studioId, token) => lock.renew(reconcileLockKey(studioId), token),
  };
}

// ---------------------------------------------------------------------------
// §2, the ROUTE COORDINATOR: a single global ownership-token lock + a durable
// global studio cursor. It serializes route invocations (so two invocations can
// never race the studio cursor) and remembers which studio was last attempted, so
// the sweep resumes AFTER it next time and every eligible studio eventually gets a
// turn even when every invocation hits its deadline. The per-studio locks remain
// the mutation-safety boundary; this lock only guards the global cursor + ordering.
// ---------------------------------------------------------------------------
// There are EXACTLY TWO coordinators (never held simultaneously by one route
// invocation): the MAIN reconciliation coordinator (below) and the DEAD-ALERT
// coordinator. Each has its own lock key + its own DURABLE cursor (no expiry): the
// last-attempted immutable studio id, only ever written under that coordinator's token.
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
      // Plain read: the coordinator lock was just acquired.
      if (!redis) return { ok: false as const };
      try {
        const raw = await redis.get(C);
        return { ok: true as const, cursor: raw == null ? null : String(raw) };
      } catch {
        return { ok: false as const };
      }
    },
    // Token-guarded: advance/clear the cursor ONLY while we still own the lock.
    writeCursor: (token, cursor) => writeWhileOwned(redis, K, token, C, cursor),
  };
}

// Production factories: bind to the deployed Upstash. When Upstash is absent (e.g.
// local/dev without creds), the lock is fail-CLOSED and every studio is skipped:
// the reconcile route then reports "unavailable" and does no work.
export function createUpstashReconcileLock(): ReconcileLock {
  return createReconcileLock(ownershipRedisFromEnv());
}

export function createUpstashReconcileCoordinator(): ReconcileCoordinator {
  return createReconcileCoordinator(ownershipRedisFromEnv());
}

// The SEPARATE dead-row alert coordinator (its own lock + durable cursor namespace).
// Fail-closed when Upstash is absent, exactly like the main coordinator.
export function createUpstashReconcileDeadAlertCoordinator(): ReconcileCoordinator {
  return createReconcileCoordinator(ownershipRedisFromEnv(), {
    lockKey: RECONCILE_DEAD_ALERT_LOCK_KEY,
    cursorKey: RECONCILE_DEAD_ALERT_CURSOR_KEY,
  });
}
