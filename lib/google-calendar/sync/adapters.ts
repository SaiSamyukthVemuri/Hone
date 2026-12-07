import "server-only";
import { computeBackoff } from "./backoff";
import { isDead, isDone, isRetry, resultToRpcParams, type ClaimedJob, type JobResult } from "./job-result";

export type ClaimFn = (batchSize: number) => Promise<ClaimedJob[]>;
export type RecordResultParams = {
  id: string;
  claimToken: string;
  ok: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  retryAfterSeconds: number | null;
};
export type RecordFn = (params: RecordResultParams) => Promise<string>;
export type HandleFn = (job: ClaimedJob) => Promise<JobResult>;

export type BatchSummary = {
  claimed: number;
  done: number;
  retried: number;
  dead: number;
  byCode: Record<string, number>;
  timedOut: boolean;
};

export type CronBatchDeps = {
  claim: ClaimFn;
  record: RecordFn;
  handle: HandleFn;
  batchSize?: number;
  deadlineMs?: number;
  now?: () => number;
  rng?: () => number;
};

function emptySummary(): BatchSummary {
  return { claimed: 0, done: 0, retried: 0, dead: 0, byCode: {}, timedOut: false };
}

export async function runCalendarSyncCronBatch(deps: CronBatchDeps): Promise<BatchSummary> {
  const now = deps.now ?? Date.now;
  const batchSize = Math.min(25, Math.max(1, Math.floor(deps.batchSize ?? 25)));
  const summary = emptySummary();

  const jobs = await deps.claim(batchSize);
  summary.claimed = jobs.length;

  for (const job of jobs) {
    if (deps.deadlineMs !== undefined && now() >= deps.deadlineMs) {
      summary.timedOut = true;
      break;
    }
    const result = await deps.handle(job);
    const backoff = computeBackoff({
      attempts: job.attempts,
      retryAfterSeconds: result.retryAfterSeconds ?? null,
      rng: deps.rng,
    });
    const params = resultToRpcParams(result, backoff);
    await deps.record({
      id: job.id,
      claimToken: job.claimToken,
      ok: params.ok,
      errorCode: params.errorCode,
      errorMessage: params.errorMessage,
      retryAfterSeconds: params.retryAfterSeconds,
    });
    summary.byCode[result.code] = (summary.byCode[result.code] ?? 0) + 1;
    if (isDone(result.code)) summary.done += 1;
    else if (isRetry(result.code)) summary.retried += 1;
    else if (isDead(result.code)) summary.dead += 1;
  }
  return summary;
}

export type WorkerLoopDeps = CronBatchDeps & {
  maxIterations?: number;
  shouldStop?: () => boolean;
};

export async function runCalendarSyncWorkerLoop(deps: WorkerLoopDeps): Promise<BatchSummary> {
  const totals = emptySummary();
  let iterations = 0;
  while (!deps.shouldStop?.() && (deps.maxIterations === undefined || iterations < deps.maxIterations)) {
    const s = await runCalendarSyncCronBatch(deps);
    totals.claimed += s.claimed;
    totals.done += s.done;
    totals.retried += s.retried;
    totals.dead += s.dead;
    totals.timedOut = totals.timedOut || s.timedOut;
    for (const [code, n] of Object.entries(s.byCode)) totals.byCode[code] = (totals.byCode[code] ?? 0) + n;
    iterations += 1;
    if (s.claimed === 0) break;
  }
  return totals;
}
