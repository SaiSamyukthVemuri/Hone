import "server-only";
import { thrownErrorClass } from "@/lib/logging/error-class";
import { safeLog } from "@/lib/logging/safe-log";
import type { DailyJobKey } from "./jobs";
import { measureRun, outcomeOf, type JobResult } from "./measure";
import { checkJobHealth } from "./report";
import { noteJobRun, noteJobStart, runLogConfigured, within } from "./run-log";

const MEASURE_TIMEOUT_MS = 3_000;
const CHECK_TIMEOUT_MS = 8_000;

async function recordJobRun(key: DailyJobKey, startedAt: string, result: JobResult | null): Promise<void> {
  if (!runLogConfigured()) return;
  const finishedAt = new Date().toISOString();
  try {
    const measured = await within(measureRun(key, result), MEASURE_TIMEOUT_MS).catch(() => ({ outcome: outcomeOf(result), left: null }));
    if (measured) await noteJobRun(key, { startedAt, finishedAt, ...measured });
    await within(checkJobHealth(), CHECK_TIMEOUT_MS);
  } catch (err) {
    safeLog.error(JSON.stringify({ event: "job_health_check_failed", job: key, err_class: thrownErrorClass(err), timestamp: new Date().toISOString() }));
  }
}

async function resultOf(response: Response): Promise<JobResult> {
  const body: unknown = await response.clone().json().catch(() => null);
  return { status: response.status, body };
}

// Constraint: keeping records must never change a job's answer, its error or its work.
export function trackJobRun(key: DailyJobKey): { answer: (response: Response) => Response; finish: () => Promise<void> } {
  const startedAt = new Date().toISOString();
  const noted = noteJobStart(key, startedAt);
  let given: Response | null = null;
  return {
    answer: (response) => (given = response),
    finish: async () => {
      await noted;
      await recordJobRun(key, startedAt, given && (await resultOf(given)));
    },
  };
}

export async function withJobRun(key: DailyJobKey, run: () => Promise<Response>): Promise<Response> {
  const job = trackJobRun(key);
  try {
    return job.answer(await run());
  } finally {
    await job.finish();
  }
}
