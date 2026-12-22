import type { JobDefinition } from "./jobs";
import type { ProblemState } from "./assess";

export function amount(waiting: NonNullable<JobDefinition["waiting"]>, n: number): string {
  const orMore = waiting.countsUpTo !== undefined && n >= waiting.countsUpTo ? " or more" : "";
  return `${n}${orMore} ${n === 1 ? waiting.one : waiting.many}`;
}

export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
}

export function describeProblem(job: JobDefinition, state: ProblemState, nowMs: number): { what: string; next: string } {
  const reminders = job.key === "appointment-reminders";
  const every = reminders ? "every 15 minutes" : "once a day";
  switch (state.kind) {
    case "not_running": {
      const next = reminders
        ? "Check that the reminder job is on at cron-job.org and that its secret matches CRON_SECRET."
        : "Check this job under Cron Jobs in Vercel.";
      if (state.slowMinutes !== null) {
        return { what: `Runs are too far apart. The last two were ${state.slowMinutes} minutes apart, and it should run ${every}.`, next };
      }
      return {
        what: state.since === null
          ? `No run is on record. It should run ${every}.`
          : `It has not run for ${duration(nowMs - Date.parse(state.since))}. It should run ${every}.`,
        next,
      };
    }
    case "failing": {
      const what = state.unfinished
        ? "The last run started but did not finish."
        : state.runs === null
          ? "It is running, but the latest runs failed."
          : state.runs === 1 ? "The last run failed." : `The last ${state.runs} runs failed.`;
      return { what, next: "Open the Vercel logs for this job to see why." };
    }
    case "behind": {
      if (state.growth === null || job.waiting === null) {
        return { what: "It is running, but it cannot get through all the work in one run.", next: "Run it more often, or let each run do more." };
      }
      const { from, to, runs, growing } = state.growth;
      const what = growing
        ? `It is running, but work is piling up. ${amount(job.waiting, to)} left at the last count, up from ${from}.`
        : `It is running, but it has not caught up in ${runs} runs. ${amount(job.waiting, to)} left at the last count.`;
      return { what, next: "Run it more often, or let each run do more." };
    }
  }
}
