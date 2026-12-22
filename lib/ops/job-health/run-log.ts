import "server-only";
import type { ReminderHeartbeat } from "@/lib/cron/reminder-heartbeat";
import { REMINDER_HEARTBEAT_KEY } from "@/lib/cron/reminder-heartbeat";
import { RECONCILE_HEARTBEAT_KEY, type ReconcileHeartbeat } from "@/lib/google-calendar/sync/reconcile-heartbeat";
import { WORKER_HEARTBEAT_KEY, type WorkerHeartbeat } from "@/lib/google-calendar/sync/worker-heartbeat";
import { upstashFromEnv } from "@/lib/google-calendar/sync/upstash";
import type { JobEvidence, JobRun, RunOutcome } from "./assess";
import { DAILY_JOBS, type DailyJobKey } from "./jobs";

export const RUNS_KEPT = 14;
const KEEP_SECONDS = 60 * 60 * 24 * 30;
const STORE_TIMEOUT_MS = 2_000;
const startKey = (key: DailyJobKey) => `job_run:${key}:start`;
const runsKey = (key: DailyJobKey) => `job_run:${key}:runs`;
const watchedKey = (key: DailyJobKey) => `job_run:${key}:watched_since`;
const goodKey = (key: DailyJobKey) => `job_run:${key}:last_good`;
const emptyKey = (key: DailyJobKey) => `job_run:${key}:last_empty`;

export async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("job health step timed out")), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function runLogConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

export async function noteJobStart(key: DailyJobKey, startedAt: string): Promise<void> {
  try {
    const redis = upstashFromEnv();
    if (!redis) return;
    const write = redis.pipeline();
    write.set(startKey(key), startedAt, { ex: KEEP_SECONDS });
    for (const job of DAILY_JOBS) write.set(watchedKey(job.key), startedAt, { nx: true });
    await within(write.exec(), STORE_TIMEOUT_MS);
  } catch {
  }
}

export async function noteJobRun(key: DailyJobKey, run: JobRun): Promise<void> {
  try {
    const redis = upstashFromEnv();
    if (!redis) return;
    const write = redis.pipeline();
    write.lpush(runsKey(key), run);
    write.ltrim(runsKey(key), 0, RUNS_KEPT - 1);
    write.expire(runsKey(key), KEEP_SECONDS);
    if (run.outcome !== "failed") write.set(goodKey(key), run.finishedAt);
    if (run.left === 0) write.set(emptyKey(key), run.finishedAt);
    await within(write.exec(), STORE_TIMEOUT_MS);
  } catch {
  }
}

const OUTCOMES: ReadonlySet<unknown> = new Set<RunOutcome>(["ok", "failed", "off"]);
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const timeOrNull = (v: unknown): string | null => (isTime(v) ? v : null);

function decode(raw: unknown): Record<string, unknown> | null {
  try {
    const v: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseRun(raw: unknown): JobRun | null {
  const v = decode(raw);
  if (!v || !isTime(v.startedAt) || !isTime(v.finishedAt) || !OUTCOMES.has(v.outcome)) return null;
  const left = typeof v.left === "number" && Number.isInteger(v.left) && v.left >= 0 ? v.left : null;
  return { startedAt: v.startedAt, finishedAt: v.finishedAt, outcome: v.outcome as RunOutcome, left };
}

export function reconcileRun(raw: unknown): JobRun | null {
  const hb = decode(raw) as Partial<ReconcileHeartbeat> | null;
  if (!hb || !isTime(hb.at)) return null;
  const left =
    typeof hb.studiosDeferred === "number" && typeof hb.studiosTruncated === "number"
      ? hb.studiosDeferred + hb.studiosTruncated
      : null;
  const broke =
    hb.cursorReadFailed || hb.cursorPersistFailed || hb.deadRowDeferred || hb.coordinatorSkipped ||
    (hb.intentVerifyFailed ?? 0) > 0 || (hb.studiosContinuationFailed ?? 0) > 0;
  const onlyRanOutOfTime = hb.outcome === "degraded" && !broke && (left ?? 0) > 0;
  return {
    startedAt: isTime(hb.startedAt) ? hb.startedAt : hb.at,
    finishedAt: hb.at,
    outcome: hb.outcome === "ok" || onlyRanOutOfTime ? "ok" : "failed",
    left,
  };
}

export function workerRun(raw: unknown): JobRun | null {
  const hb = decode(raw) as Partial<WorkerHeartbeat> | null;
  if (!hb || !isTime(hb.at)) return null;
  const onlyRanOutOfTime = hb.outcome === "degraded" && hb.timed_out === true && (hb.record_rejected ?? 0) === 0;
  return {
    startedAt: isTime(hb.started_at) ? hb.started_at : hb.at,
    finishedAt: hb.at,
    outcome: hb.outcome === "ok" || onlyRanOutOfTime ? "ok" : "failed",
    left: null,
  };
}

function withHeartbeat(runs: JobRun[], heartbeat: JobRun | null): JobRun[] {
  if (!heartbeat) return runs;
  const covered = runs[0] && Date.parse(runs[0].finishedAt) >= Date.parse(heartbeat.startedAt);
  return covered ? runs : [heartbeat, ...runs];
}

export type JobStore = {
  reminderHeartbeat: ReminderHeartbeat | null;
  daily: Record<DailyJobKey, JobEvidence>;
};

export async function readJobStore(): Promise<JobStore | null> {
  try {
    const redis = upstashFromEnv();
    if (!redis) return null;
    const read = redis.pipeline();
    read.get(REMINDER_HEARTBEAT_KEY);
    read.get(RECONCILE_HEARTBEAT_KEY);
    read.get(WORKER_HEARTBEAT_KEY);
    for (const job of DAILY_JOBS) {
      read.get(startKey(job.key));
      read.lrange(runsKey(job.key), 0, RUNS_KEPT - 1);
      read.get(watchedKey(job.key));
      read.get(goodKey(job.key));
      read.get(emptyKey(job.key));
    }
    const [reminder, reconcile, worker, ...rest] = await within(read.exec<unknown[]>(), STORE_TIMEOUT_MS * 2);
    const heartbeats: Partial<Record<DailyJobKey, JobRun | null>> = {
      "calendar-reconcile": reconcileRun(reconcile),
      "calendar-sync": workerRun(worker),
    };
    const daily = Object.fromEntries(
      DAILY_JOBS.map((job, i) => {
        const [started, stored, watched, good, empty] = rest.slice(i * 5, i * 5 + 5);
        const runs = (Array.isArray(stored) ? stored : []).map(parseRun).filter((run): run is JobRun => run !== null);
        const evidence: JobEvidence = {
          runs: withHeartbeat(runs, heartbeats[job.key] ?? null),
          startedAt: timeOrNull(started),
          watchedSince: timeOrNull(watched),
          lastGoodAt: timeOrNull(good),
          lastEmptyAt: timeOrNull(empty),
          hasQueue: job.waiting !== null,
        };
        return [job.key, evidence];
      }),
    ) as Record<DailyJobKey, JobEvidence>;
    return { reminderHeartbeat: decode(reminder) as ReminderHeartbeat | null, daily };
  } catch {
    return null;
  }
}
