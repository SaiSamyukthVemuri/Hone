import "server-only";
import { Redis } from "@upstash/redis";

const HEARTBEAT_KEY = "gcal_worker:last_run";
const HEARTBEAT_TTL_SECONDS = 60 * 60 * 24;

export type WorkerHeartbeat = {
  at: string;
  started_at?: string;
  duration_ms?: number;
  outcome?: "ok" | "degraded" | "error";
  no_work?: boolean;
  claimed?: number;
  handled?: number;
  recorded_done?: number;
  recorded_pending?: number;
  recorded_dead?: number;
  record_idempotent?: number;
  record_rejected?: number;
  record_errors?: number;
  unstarted_claimed?: number;
  timed_out?: boolean;
  error_class?: string | null;
  by_code?: Record<string, number>;
};

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? new Redis({ url, token }) : null;
}

export async function recordWorkerRun(heartbeat: WorkerHeartbeat): Promise<void> {
  try {
    const redis = getRedis();
    if (!redis) return;
    await redis.set(HEARTBEAT_KEY, heartbeat, { ex: HEARTBEAT_TTL_SECONDS });
  } catch {
    // A heartbeat write must never break the worker run.
  }
}

export async function readWorkerHeartbeat(): Promise<WorkerHeartbeat | null> {
  try {
    const redis = getRedis();
    if (!redis) return null;
    const raw = await redis.get<WorkerHeartbeat | string>(HEARTBEAT_KEY);
    if (!raw) return null;
    const hb = typeof raw === "string" ? (JSON.parse(raw) as WorkerHeartbeat) : raw;
    return hb && typeof hb.at === "string" ? hb : null;
  } catch {
    return null;
  }
}
