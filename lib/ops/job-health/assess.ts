import {
  computeReminderSchedulerStatus,
  REMINDER_STALE_AFTER_MINUTES,
  type ReminderHeartbeat,
} from "@/lib/cron/reminder-heartbeat";
import { REMINDER_SCAN_INCOMPLETE } from "./jobs";

export type RunOutcome = "ok" | "failed" | "off";

export type JobRun = {
  startedAt: string;
  finishedAt: string;
  outcome: RunOutcome;
  // Constraint: null means the count is not known; it is never read as zero.
  left: number | null;
};

export type JobEvidence = {
  runs: readonly JobRun[];
  startedAt: string | null;
  watchedSince: string | null;
  // Constraint: these two outlive the kept runs, so a long problem keeps the time it began.
  lastGoodAt: string | null;
  lastEmptyAt: string | null;
  hasQueue: boolean;
};

export type JobState =
  | { kind: "ok" }
  | { kind: "off" }
  | { kind: "no_record" }
  | { kind: "running" }
  | { kind: "uncounted" }
  | { kind: "unreadable" }
  | { kind: "not_running"; since: string | null; slowMinutes: number | null }
  | { kind: "failing"; since: string | null; runs: number | null; unfinished: boolean }
  | { kind: "behind"; since: string | null; growth: { from: number; to: number; runs: number; growing: boolean } | null };

export type ProblemState = Extract<JobState, { kind: "not_running" | "failing" | "behind" }>;

export function isProblem(state: JobState): state is ProblemState {
  return state.kind === "not_running" || state.kind === "failing" || state.kind === "behind";
}

// Constraint: a daily Vercel cron can start up to an hour late, so 24 hours of silence proves nothing.
export const DAILY_LATE_AFTER_MS = 26 * 3_600_000;
export const UNFINISHED_AFTER_MS = 15 * 60_000;
export const NEVER_EMPTIED_RUNS = 5;

const at = (iso: string): number => Date.parse(iso);

function backlog({ runs, lastEmptyAt, watchedSince }: JobEvidence): Extract<JobState, { kind: "behind" }> | null {
  const counted = runs.filter((run): run is JobRun & { left: number } => run.left !== null);
  const emptied = counted.findIndex((run) => run.left === 0);
  const streak = emptied === -1 ? counted : counted.slice(0, emptied);
  if (streak.length < 2) return null;
  const now = streak[0];
  const first = streak[streak.length - 1];
  const nearlyCleared = now.left * 2 <= Math.max(...streak.map((run) => run.left));
  const growing = now.left > first.left && !nearlyCleared;
  if (!growing && streak.length < NEVER_EMPTIED_RUNS) return null;
  return {
    kind: "behind",
    since: counted[emptied]?.finishedAt ?? lastEmptyAt ?? watchedSince ?? first.startedAt,
    growth: { from: first.left, to: now.left, runs: streak.length, growing },
  };
}

export function assessDailyJob(evidence: JobEvidence, nowMs: number): JobState {
  const { runs, startedAt, watchedSince, lastGoodAt, hasQueue } = evidence;
  const newest = runs[0] ?? null;
  const signs = [startedAt, newest?.startedAt ?? null, lastGoodAt].filter((sign) => sign !== null).map(at);
  if (signs.length === 0) {
    const watchedLongEnough = watchedSince !== null && nowMs - at(watchedSince) > DAILY_LATE_AFTER_MS;
    return watchedLongEnough ? { kind: "not_running", since: null, slowMinutes: null } : { kind: "no_record" };
  }
  const lastSign = Math.max(...signs);
  if (nowMs - lastSign > DAILY_LATE_AFTER_MS) {
    return { kind: "not_running", since: new Date(lastSign).toISOString(), slowMinutes: null };
  }

  const unfinished = startedAt !== null && (!newest || at(startedAt) > at(newest.finishedAt));
  // Constraint: a run in progress proves nothing yet, so it never counts as a recovery or as a problem.
  if (unfinished && nowMs - at(startedAt) <= UNFINISHED_AFTER_MS) return { kind: "running" };

  const firstGood = runs.findIndex((run) => run.outcome !== "failed");
  const failed = firstGood === -1 ? runs.length : firstGood;
  if (unfinished || failed > 0) {
    return {
      kind: "failing",
      since: runs[firstGood]?.finishedAt ?? lastGoodAt ?? watchedSince ?? startedAt,
      runs: failed + (unfinished ? 1 : 0),
      unfinished,
    };
  }
  if (!newest) return { kind: "no_record" };
  if (newest.outcome === "off") return { kind: "off" };
  return backlog(evidence) ?? { kind: hasQueue && newest.left === null ? "uncounted" : "ok" };
}

export type ReminderRunAlert = { event: string; createdAt: string; reason: string | null };

const RAN_OUT_OF_ROOM = new Set(["work_budget", "deadline"]);

export function assessReminders(
  heartbeat: ReminderHeartbeat | null,
  runAlerts: readonly ReminderRunAlert[],
  nowMs: number,
): JobState {
  const status = computeReminderSchedulerStatus(heartbeat, nowMs);
  if (status.status === "healthy") return { kind: "ok" };
  const since = status.lastSuccessAt;
  // Constraint: the reminder route alerts on every run that did not succeed, so a recent alert proves it ran.
  const recent = runAlerts
    .filter((a) => nowMs - at(a.createdAt) <= REMINDER_STALE_AFTER_MINUTES * 60_000 && (since === null || at(a.createdAt) > at(since)))
    .sort((a, b) => at(b.createdAt) - at(a.createdAt));
  if (recent.length > 0) {
    const ranOutOfRoom = recent[0].event === REMINDER_SCAN_INCOMPLETE && RAN_OUT_OF_ROOM.has(recent[0].reason ?? "");
    return ranOutOfRoom
      ? { kind: "behind", since, growth: null }
      : { kind: "failing", since, runs: null, unfinished: false };
  }
  return status.failingAxis === "cadence"
    ? { kind: "not_running", since: status.previousInvokedAt, slowMinutes: status.observedIntervalMinutes }
    : { kind: "not_running", since, slowMinutes: null };
}
