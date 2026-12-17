import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

export const RETENTION_BATCH_SIZE = 500;
export const RETENTION_MAX_CALLS = 20;
export const RETENTION_TICK_BUDGET_MS = 12_000;

export type RetentionCounts = {
  erasedAnswers: number;
  failedAnswers: number;
  purgeFailed: number;
  purgedEraseRecords: number;
  purgedOutbox: number;
  purgedRuns: number;
  remainingAnswers: number;
  remainingEraseRecords: number;
  remainingOutbox: number;
};

export type RetentionErrorClass = "exception" | "timeout" | "route_error" | "unknown";

export type RetentionTick =
  | { ok: true; calls: number; counts: RetentionCounts; remaining: number; stoppedEarly: boolean; partialFailure: boolean }
  | { ok: true; skipped: "not_installed" }
  | { ok: false; calls: number; counts: RetentionCounts; errorClass: RetentionErrorClass; failureRecorded: boolean };

export type RetentionRpcClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

export const ZERO_RETENTION_COUNTS: RetentionCounts = {
  erasedAnswers: 0,
  failedAnswers: 0,
  purgeFailed: 0,
  purgedEraseRecords: 0,
  purgedOutbox: 0,
  purgedRuns: 0,
  remainingAnswers: 0,
  remainingEraseRecords: 0,
  remainingOutbox: 0,
};

const FUNCTION_MISSING = new Set(["PGRST202", "42883"]);
const TIMEOUT_CODES = new Set(["57014", "55P03"]);

const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

function readRow(data: unknown): (RetentionCounts & { outcome: string }) | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  const parsed = {
    erasedAnswers: count(r.erased_answers),
    failedAnswers: count(r.failed_answers),
    purgeFailed: count(r.purge_failed),
    purgedEraseRecords: count(r.purged_erase_records),
    purgedOutbox: count(r.purged_outbox),
    purgedRuns: count(r.purged_runs),
    remainingAnswers: count(r.remaining_answers),
    remainingEraseRecords: count(r.remaining_erase_records),
    remainingOutbox: count(r.remaining_outbox),
  };
  if (Object.values(parsed).some((v) => v === null)) return null;
  if (r.outcome !== "success" && r.outcome !== "partial_failure") return null;
  if ((r.outcome === "partial_failure") !== ((parsed.failedAnswers as number) + (parsed.purgeFailed as number) > 0)) return null;
  return { ...(parsed as RetentionCounts), outcome: r.outcome };
}

export const remainingTotal = (c: RetentionCounts) => c.remainingAnswers + c.remainingEraseRecords + c.remainingOutbox;

export function classifyRetentionFailure(error: unknown, thrown: boolean): RetentionErrorClass {
  if (thrown) {
    const c = thrownErrorClass(error);
    return c === "timeout" || c === "abort" ? "timeout" : "exception";
  }
  return TIMEOUT_CODES.has(dbErrorCode(error)) ? "timeout" : "exception";
}

async function recordFailure(admin: RetentionRpcClient, errorClass: RetentionErrorClass): Promise<boolean> {
  try {
    const { error } = await admin.rpc("record_waitlist_retention_failure", { p_error_class: errorClass });
    return !error;
  } catch {
    return false;
  }
}

export async function runRetentionCleanup(
  admin: RetentionRpcClient,
  opts: { batchSize?: number; maxCalls?: number; budgetMs?: number; now?: () => number } = {},
): Promise<RetentionTick> {
  const batchSize = opts.batchSize ?? RETENTION_BATCH_SIZE;
  const maxCalls = opts.maxCalls ?? RETENTION_MAX_CALLS;
  const budgetMs = opts.budgetMs ?? RETENTION_TICK_BUDGET_MS;
  const now = opts.now ?? Date.now;
  const started = now();
  const total: RetentionCounts = { ...ZERO_RETENTION_COUNTS };
  let calls = 0;

  const fail = async (errorClass: RetentionErrorClass): Promise<RetentionTick> => ({
    ok: false,
    calls,
    counts: { ...total },
    errorClass,
    failureRecorded: await recordFailure(admin, errorClass),
  });

  while (calls < maxCalls && (calls === 0 || now() - started < budgetMs)) {
    calls += 1;
    let res: { data: unknown; error: { code?: string } | null };
    try {
      res = await admin.rpc("run_waitlist_retention_cleanup", { p_batch_size: batchSize });
    } catch (e) {
      return fail(classifyRetentionFailure(e, true));
    }
    if (res.error) {
      if (calls === 1 && FUNCTION_MISSING.has(dbErrorCode(res.error))) return { ok: true, skipped: "not_installed" };
      return fail(classifyRetentionFailure(res.error, false));
    }
    const got = readRow(res.data);
    if (!got) return fail("unknown");
    total.erasedAnswers += got.erasedAnswers;
    total.failedAnswers = got.failedAnswers;
    total.purgeFailed = got.purgeFailed;
    total.purgedEraseRecords += got.purgedEraseRecords;
    total.purgedOutbox += got.purgedOutbox;
    total.purgedRuns += got.purgedRuns;
    total.remainingAnswers = got.remainingAnswers;
    total.remainingEraseRecords = got.remainingEraseRecords;
    total.remainingOutbox = got.remainingOutbox;
    if (remainingTotal(got) === 0) break;
    if (got.erasedAnswers + got.purgedEraseRecords + got.purgedOutbox + got.purgedRuns === 0) break;
  }
  const remaining = remainingTotal(total);
  return { ok: true, calls, counts: total, remaining, stoppedEarly: remaining > 0, partialFailure: total.failedAnswers + total.purgeFailed > 0 };
}
