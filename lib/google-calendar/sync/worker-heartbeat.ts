import "server-only";
import { createHeartbeatKey } from "./upstash";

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

export const WORKER_HEARTBEAT_KEY = "gcal_worker:last_run";
const heartbeat = createHeartbeatKey<WorkerHeartbeat>(WORKER_HEARTBEAT_KEY, 60 * 60 * 24);

export const recordWorkerRun = heartbeat.record;

export const readWorkerHeartbeat = heartbeat.read;
