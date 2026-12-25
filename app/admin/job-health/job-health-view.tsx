import { actionClass, AdminHeader, SectionHead } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { ErrorState, SuccessState } from "@/components/ui/feedback-state";
import { Sparkline } from "@/components/ui/sparkline";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import { STATUS_TONE } from "@/components/ui/status-tone";
import { amount, duration } from "@/lib/ops/job-health/describe";
import type { JobHealthReport, JobHealthRow } from "@/lib/ops/job-health/report";

const STATUS: Record<JobHealthRow["state"], { label: string; tone: StatusTone }> = {
  not_running: { label: "Did not run", tone: STATUS_TONE.failed },
  failing: { label: "Failed", tone: STATUS_TONE.failed },
  behind: { label: "Falling behind", tone: STATUS_TONE.needs_action },
  unreadable: { label: "Not known", tone: STATUS_TONE.nothing_to_do },
  uncounted: { label: "Not counted", tone: STATUS_TONE.nothing_to_do },
  running: { label: "Running now", tone: STATUS_TONE.nothing_to_do },
  no_record: { label: "Waiting for its first run", tone: STATUS_TONE.nothing_to_do },
  off: { label: "Switched off", tone: STATUS_TONE.off },
  ok: { label: "Working", tone: STATUS_TONE.on_track },
};

const PROBLEMS: readonly JobHealthRow["state"][] = ["not_running", "failing", "behind"];

function WaitingFigure({ job }: { job: JobHealthRow }) {
  if (job.waiting === null || job.state === "off") return null;
  const known = job.left !== null;
  return (
    <div className="flex items-end justify-between gap-3 sm:justify-end">
      <div className="flex flex-col sm:items-end">
        <span className="text-xs text-fg-muted">Left after the last run</span>
        <span className={known ? "font-medium tabular-nums" : "text-fg-muted"}>{known ? amount(job.waiting, job.left as number) : job.state === "unreadable" ? "Not known" : job.lastRunAt ? "Not counted" : "Not counted yet"}</span>
      </div>
      {job.history.some((n) => n > 0) ? (
        <Sparkline size="compact" shape="bars" tone={job.state === "behind" ? "attention" : "neutral"} values={job.history} label={`Left after each of the last ${job.history.length} runs: ${job.history.join(", ")}`} />
      ) : null}
    </div>
  );
}

function JobRow({ job, checkedAt }: { job: JobHealthRow; checkedAt: string }) {
  const status = STATUS[job.state];
  return (
    <li className="grid gap-x-6 gap-y-2 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_15rem]" data-job={job.key} data-state={job.state}>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="font-medium text-fg">{job.label}</h3>
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
        </div>
        <p className="text-fg-muted">{job.does}</p>
        {job.what ? <p className="text-fg">{job.what}</p> : null}
        {job.next ? <p className="text-fg-muted">{job.next}</p> : null}
        {job.alertOpen ? (
          <div>
            <PendingLink href="/admin/ops-alerts" className={buttonClasses()}>See the alert</PendingLink>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 sm:items-end sm:text-right">
        <div className="flex flex-col">
          <span>{job.lastRunAt ? `${job.key === "appointment-reminders" ? "Last good run" : "Last finished"} ${duration(Date.parse(checkedAt) - Date.parse(job.lastRunAt))} ago` : job.state === "unreadable" ? "Last run not known" : "No run on record"}</span>
          {job.nextRunAt && job.state !== "off" ? <span className="text-xs text-fg-muted">Next run <FormattedDateTime iso={job.nextRunAt} /></span> : null}
        </div>
        <WaitingFigure job={job} />
      </div>
    </li>
  );
}

function JobList({ title, aside, jobs, checkedAt }: { title: string; aside: string; jobs: JobHealthRow[]; checkedAt: string }) {
  if (jobs.length === 0) return null;
  return (
    <section className="mt-8">
      <SectionHead title={title} action={<span className="text-sm text-fg-muted">{aside}</span>} />
      <ul className="flex flex-col divide-y divide-line border-b border-line">
        {jobs.map((job) => <JobRow key={job.key} job={job} checkedAt={checkedAt} />)}
      </ul>
    </section>
  );
}

const plural = (n: number) => `${n} ${n === 1 ? "job" : "jobs"}`;

export function JobHealthView({ report, unwatched }: { report: JobHealthReport; unwatched: readonly string[] }) {
  const problems = report.jobs.filter((job) => PROBLEMS.includes(job.state));
  const unknown = report.jobs.filter((job) => job.state === "unreadable" || job.state === "uncounted");
  const running = report.jobs.filter((job) => job.state === "running");
  const rest = report.jobs.filter((job) => ![problems, unknown, running].some((list) => list.includes(job)));
  const allWorking = rest.length === report.jobs.length && rest.every((job) => job.state === "ok" || job.state === "off");
  const someOff = rest.some((job) => job.state === "off");
  return (
    <div>
      <AdminHeader title="Job health" facts={["The work Hone does on a schedule", "Whether it is keeping up"]}
        actions={<PendingLink href="/admin/job-health" className={actionClass("light")} pendingLabel="Checking again">Check again</PendingLink>} />
      <div className="mt-5">
      {report.records === "unreadable" ? (
        <ErrorState title="The job records could not be read." description="Nothing below is known to be working. Try again in a minute." />
      ) : report.records === "not_set_up" ? (
        <ErrorState title="Job records are not set up here." description="This copy of Hone has no Upstash settings, so it cannot tell when a job last ran." />
      ) : null}
      {allWorking ? <SuccessState title={someOff ? "Every job that is switched on is working." : "Every job is working."} description="They ran on time, and no work is piling up." mark={<SuccessCheck still />} /> : null}
      </div>
      <JobList title="Needs attention" aside={plural(problems.length)} jobs={problems} checkedAt={report.checkedAt} />
      <JobList title="Not known" aside={plural(unknown.length)} jobs={unknown} checkedAt={report.checkedAt} />
      <JobList title="Running now" aside={plural(running.length)} jobs={running} checkedAt={report.checkedAt} />
      <JobList title="No problem found" aside={plural(rest.length)} jobs={rest} checkedAt={report.checkedAt} />
      {unwatched.length > 0 ? (
        <section className="mt-8">
          <SectionHead title="Scheduled, but not checked here" action={<span className="text-sm text-fg-muted">{plural(unwatched.length)}</span>} />
          <ul className="flex flex-col gap-1 py-4 text-sm">
            {unwatched.map((path) => <li key={path} className="break-all font-mono text-xs">{path}</li>)}
          </ul>
        </section>
      ) : null}
      <p className="mt-6 max-w-[65ch] text-sm text-fg-muted" data-testid="job-health-alerts">
        {report.alertsOn
          ? "Alerts are on. Each problem found here gets one alert, and it closes by itself when the job works again. A daily job counts as missed after 26 hours."
          : "Alerts for these checks are off. The reminder and waitlist alerts Hone already had still work. A daily job counts as missed after 26 hours."}
      </p>
    </div>
  );
}
