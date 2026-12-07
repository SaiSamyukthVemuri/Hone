import "server-only";
import type { RefreshCoordinator } from "./token-manager";
import { createOwnershipLock, ownershipRedisFromEnv, type OwnershipRedis } from "./upstash";

// Google Calendar: Phase B2.3-c2: the PRODUCTION cross-process token-refresh
// mutex, backed by the Upstash Redis that already powers public rate limiting,
// the reminder heartbeat, and the B2.3-b reconciliation lock.
//
// WHY UPSTASH (architecture amendment, not a workaround):
//   The worker-drain route runs on serverless Vercel functions through the
//   service-role PostgREST client. There is NO pooled raw-Postgres connection
//   held across the refresh, so `pg_advisory_xact_lock` (createPgRefreshCoordinator)
//   cannot span the protected critical section without adding `pg` to the
//   production bundle, a raw-DB connection secret, and a new environment variable
//   none of which exist and none of which this phase is authorized to add. A
//   Redis ownership-token lock is the correct, already-deployed cross-process
//   primitive. This is the established production runtime, not a temporary hack.
//
// NARROW SCOPE: this is the existing RefreshCoordinator interface: a per-connection
// TOKEN-LIFECYCLE mutex, NOT a worker-route/queue/studio coordinator. Worker
// concurrency is owned entirely by claim_calendar_sync_op + FOR UPDATE SKIP LOCKED
// + claim tokens + lease expiry + the reaper. The only two Google Calendar
// orchestration coordinators remain reconciliation and dead-row alerting; this
// mutex is not a third one. Its ONLY protected callback is the token manager's
// refresh critical section (reload connection, load+decrypt refresh token, call
// Google refresh, persist a rotated refresh token, touch expiry, populate the
// process access-token cache).
//
// FAIL-CLOSED: a held lock, an unconfigured backend, or a thrown Redis error all
// prevent the callback from running (a safe typed throw). The token manager's
// existing `.catch()` converts that into its bounded `retry_transient`
// `refresh_lock_error`, so an uncoordinated refresh (which could race a rotated-
// token persist across processes) NEVER happens. There is no busy-wait and no
// retry loop inside runExclusive.
//
// NON-SENSITIVE: the key is derived solely from the connection id; the value is a
// random ownership token. NO access token, refresh token, OAuth/client secret,
// appointment/Google/calendar data, or CRON_SECRET is ever stored in Redis, and
// the connection id / raw Redis error is never logged or surfaced.

// The tiny redis seam the coordinator needs: trivially mockable in tests.
export type RefreshLockRedis = Pick<OwnershipRedis, "set" | "eval">;

// Fixed TTL. Safely exceeds both the whole worker-route budget and the single
// refresh critical section (a bounded ~10s Google refresh + encrypted-token +
// expiry persistence). NOT caller-controlled. Matches the reconcile lock's 120s.
export const GCAL_REFRESH_LOCK_TTL_SECONDS = 120;

export function refreshLockKey(connectionId: string): string {
  return `gcal_refresh:lock:${connectionId}`;
}

// A safe, typed internal error. Carries NO connection id and NO raw Redis message
// (only a coarse reason), so nothing sensitive can leak if it is ever logged. The
// token manager converts any throw here into `refresh_lock_error` (transient).
export class RefreshLockUnavailableError extends Error {
  readonly reason: "unavailable" | "held";
  constructor(reason: "unavailable" | "held") {
    super(`refresh lock ${reason}`);
    this.name = "RefreshLockUnavailableError";
    this.reason = reason;
  }
}

// Build a coordinator over an INJECTED redis-like client (tests supply a mock or a
// throwing client). `newToken` is injectable for deterministic tests.
export function createRefreshCoordinator(
  redis: RefreshLockRedis | null,
  opts: { ttlSeconds?: number; newToken?: () => string } = {},
): RefreshCoordinator {
  const lock = createOwnershipLock(redis, { ttlSeconds: opts.ttlSeconds ?? GCAL_REFRESH_LOCK_TTL_SECONDS, newToken: opts.newToken });

  return {
    async runExclusive<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
      // Atomic acquire (SET NX EX). No backend, a held lock, or a thrown Redis error
      // all fail CLOSED with a typed throw: no busy-wait, no retry loop, never an
      // uncoordinated refresh.
      const key = refreshLockKey(connectionId);
      const acquired = await lock.acquire(key);
      if (!acquired.ok) throw new RefreshLockUnavailableError(acquired.reason);
      try {
        return await fn();
      } finally {
        // Best-effort ownership-safe release (never corrupts the completed callback
        // result). If it fails, the TTL expires the lease.
        await lock.release(key, acquired.token);
      }
    },
  };
}

// PRODUCTION factory. Binds the coordinator to the deployed Upstash. When Upstash
// is absent (local/dev without creds), the coordinator is fail-CLOSED: every
// refresh reports the token manager's bounded `refresh_lock_error` transient
// rather than refreshing without cross-process mutual exclusion. Never falls back
// to inProcessOnlyCoordinator; never logs an env value.
export function createUpstashRefreshCoordinator(): RefreshCoordinator {
  return createRefreshCoordinator(ownershipRedisFromEnv());
}
