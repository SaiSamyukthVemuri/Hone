import { deploymentSchedules } from "@/tests/helpers/kappa-targets";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assessDailyJob, assessReminders, type JobEvidence, type JobRun } from "@/lib/ops/job-health/assess";
import { ALL_JOBS, DAILY_JOBS, jobPath, nextDailyRun, unwatchedJobs } from "@/lib/ops/job-health/jobs";
import { amount, describeProblem, duration } from "@/lib/ops/job-health/describe";

const NOW = Date.parse("2026-12-22T14:00:00.000Z");
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const run = (hoursAgo: number, left: number | null, outcome: JobRun["outcome"] = "ok"): JobRun => ({ startedAt: ago(hoursAgo), finishedAt: ago(hoursAgo - 0.01), outcome, left });
const daily = (...lefts: (number | null)[]) => lefts.map((left, i) => run(1 + i * 24, left));
const assess = (runs: JobRun[], extra: Partial<JobEvidence> = {}) =>
  assessDailyJob({ runs, startedAt: runs[0]?.startedAt ?? null, watchedSince: ago(24 * 40), lastGoodAt: null, lastEmptyAt: null, hasQueue: true, ...extra }, NOW);

describe("a daily job that did not run", () => {
  it("is fine 25 hours after its last run, and missed after 26", () => {
    expect(assess([run(25, 0)]).kind).toBe("ok");
    expect(assess([run(26.1, 0)])).toEqual({ kind: "not_running", since: ago(26.1), slowMinutes: null });
  });
  it("is missed, not falling behind, when it stopped while work was piling up", () => {
    expect(assess([run(30, 9), run(54, 4)]).kind).toBe("not_running");
  });
  it("with no record: waits for the first day, then says it did not run", () => {
    expect(assess([], { watchedSince: ago(10) }).kind).toBe("no_record");
    expect(assess([], { watchedSince: null }).kind).toBe("no_record");
    expect(assess([], { watchedSince: ago(27) })).toEqual({ kind: "not_running", since: null, slowMinutes: null });
  });
});

describe("a daily job that ran and failed", () => {
  it("counts the failed runs in a row and dates the problem from the last good run", () => {
    expect(assess([run(1, 0, "failed"), run(25, 0, "failed"), run(49, 0)])).toEqual({ kind: "failing", since: ago(48.99), runs: 2, unfinished: false });
    expect(assess([run(1, 0, "failed"), run(25, 0, "failed")], { lastGoodAt: ago(400) })).toMatchObject({ kind: "failing", since: ago(400) });
    expect(assess([run(1, 0, "failed")])).toMatchObject({ kind: "failing", since: ago(24 * 40) });
    expect(assess([run(1, 0), run(25, 0, "failed")]).kind).toBe("ok");
  });
  it("sees a run that started and never finished, but not one that is still working or that another run overtook", () => {
    expect(assess([run(25, 0)], { startedAt: ago(1) })).toEqual({ kind: "failing", since: ago(24.99), runs: 1, unfinished: true });
    expect(assess([run(25, 0)], { startedAt: ago(0.1) }).kind).toBe("running");
    expect(assess([run(49, 0)], { startedAt: ago(0.1) }).kind).toBe("running");
    expect(assess([], { startedAt: ago(0.1) }).kind).toBe("running");
    expect(assess([{ ...run(1, 0), finishedAt: ago(0.9) }], { startedAt: ago(0.95) }).kind).toBe("ok");
  });
});

describe("a daily job that ran and left work behind", () => {
  it("is quiet for an empty queue, for work left once, and for work it is catching up on", () => {
    expect(assess(daily(0, 0, 0, 0, 0, 0)).kind).toBe("ok");
    expect(assess(daily(3, 0, 0)).kind).toBe("ok");
    expect(assess(daily(2, 5, 0)).kind).toBe("ok");
    expect(assess(daily(4, 4, 0)).kind).toBe("ok");
  });
  it("is falling behind when more is left than when the pile began, even after one better day", () => {
    expect(assess(daily(5, 3, 0))).toEqual({ kind: "behind", since: ago(48.99), growth: { from: 3, to: 5, runs: 2, growing: true } });
    expect(assess(daily(7, 8, 2, 0)).kind).toBe("behind");
  });
  it("is falling behind when five runs in a row never emptied the queue", () => {
    expect(assess(daily(3, 3, 3, 3)).kind).toBe("ok");
    expect(assess(daily(3, 3, 3, 3, 3)).kind).toBe("behind");
  });
  it("recovers when the queue is empty or smaller than when the pile began", () => {
    expect(assess(daily(0, 9, 5, 3)).kind).toBe("ok");
    expect(assess(daily(1, 9, 5, 3)).kind).toBe("ok");
  });
  it("is quiet on the day a spike has nearly cleared, and not while most of it is still there", () => {
    expect(assess(daily(2, 90, 1, 0)).kind).toBe("ok");
    expect(assess(daily(60, 90, 1, 0)).kind).toBe("behind");
  });
  it("five runs that never emptied the queue are not called growing when the queue is shrinking", () => {
    expect(assess(daily(2, 1, 1, 90, 1))).toMatchObject({ kind: "behind", growth: { growing: false } });
  });
  it("never reads an unknown count as zero, so a failed count does not look like a recovery", () => {
    expect(assess(daily(null, 5, 3)).kind).toBe("behind");
    expect(assess(daily(null, null)).kind).toBe("uncounted");
    expect(assess(daily(null, 0)).kind).toBe("uncounted");
    expect(assess(daily(null, null), { hasQueue: false }).kind).toBe("ok");
  });
});

it("a job is switched off only while it still runs and says so", () => {
  expect(assess([run(20, null, "off")]).kind).toBe("off");
  expect(assess([run(400, null, "off")]).kind).toBe("not_running");
  expect(assess([run(25, null, "off")], { startedAt: ago(1) }).kind).toBe("failing");
});

describe("reminders", () => {
  const minutes = (n: number) => new Date(NOW - n * 60_000).toISOString();
  const alert = (m: number, reason: string | null, event = "reminder_scan_incomplete") => ({ event, createdAt: minutes(m), reason });
  it("a recent good run is healthy, whatever failed before it", () => {
    expect(assessReminders({ at: minutes(10) }, [alert(20, "work_budget")], NOW).kind).toBe("ok");
  });
  it("silence is a job that did not run", () => {
    expect(assessReminders({ at: minutes(60) }, [], NOW)).toEqual({ kind: "not_running", since: minutes(60), slowMinutes: null });
    expect(assessReminders(null, [], NOW)).toEqual({ kind: "not_running", since: null, slowMinutes: null });
    expect(assessReminders({ at: minutes(300) }, [alert(290, "coordination")], NOW).kind).toBe("not_running");
  });
  it("runs that only stop because the list is too long are falling behind", () => {
    expect(assessReminders({ at: minutes(60) }, [alert(5, "work_budget"), alert(20, "work_budget")], NOW).kind).toBe("behind");
    expect(assessReminders({ at: minutes(60) }, [alert(5, "deadline")], NOW).kind).toBe("behind");
  });
  it("any other recent bad run is a failure, and the newest one decides", () => {
    expect(assessReminders({ at: minutes(60) }, [alert(20, "work_budget"), alert(5, "coordination")], NOW).kind).toBe("failing");
    expect(assessReminders(null, [alert(5, null, "cron_route_failed")], NOW).kind).toBe("failing");
  });
  it("runs that are too far apart say how far", () => {
    expect(assessReminders({ at: minutes(5), invokedAt: minutes(5), previousInvokedAt: minutes(45) }, [], NOW)).toEqual({ kind: "not_running", since: minutes(45), slowMinutes: 40 });
  });
});

describe("the job list", () => {
  const crons = (deploymentSchedules(readFileSync(path.resolve(__dirname, "../../../../vercel.json"), "utf8")).production as { crons: { path: string; schedule: string }[] }).crons;
  it("every daily job is scheduled in vercel.json at the time shown", () => {
    const byPath = new Map(crons.map((c) => [c.path, c.schedule]));
    for (const job of DAILY_JOBS) expect(byPath.get(jobPath(job.key)), job.key).toBe(job.schedule);
  });
  it("names a scheduled job that nobody added here", () => {
    expect(unwatchedJobs([...crons.filter((c) => ALL_JOBS.some((j) => jobPath(j.key) === c.path)), { path: "/api/cron/new-job" }])).toEqual(["/api/cron/new-job"]);
  });
  it("works out the next daily run", () => {
    expect(nextDailyRun("0 13 * * *", NOW)).toBe("2026-12-23T13:00:00.000Z");
    expect(nextDailyRun("30 15 * * *", NOW)).toBe("2026-12-22T15:30:00.000Z");
    expect(nextDailyRun("*/15 * * * *", NOW)).toBeNull();
  });
});

describe("words", () => {
  const photos = DAILY_JOBS.find((j) => j.key === "drain-profile-photo-deletions")!;
  it("says when a count is only a minimum", () => {
    expect(amount(photos.waiting!, 1)).toBe("1 photo");
    expect(amount(photos.waiting!, 100)).toBe("100 or more photos");
  });
  it("keeps durations short", () => {
    expect([duration(20_000), duration(45 * 60_000), duration(30 * HOUR), duration(72 * HOUR)]).toEqual(["1 minute", "45 minutes", "30 hours", "3 days"]);
  });
  it("tells a missed job from one that is falling behind", () => {
    expect(describeProblem(photos, { kind: "not_running", since: ago(30), slowMinutes: null }, NOW).what).toBe("It has not run for 30 hours. It should run once a day.");
    expect(describeProblem(photos, { kind: "behind", since: ago(25), growth: { from: 3, to: 12, runs: 2, growing: true } }, NOW).what).toBe("It is running, but work is piling up. 12 photos left at the last count, up from 3.");
    expect(describeProblem(photos, { kind: "behind", since: ago(25), growth: { from: 1, to: 2, runs: 5, growing: false } }, NOW).what).toBe("It is running, but it has not caught up in 5 runs. 2 photos left at the last count.");
  });
});
