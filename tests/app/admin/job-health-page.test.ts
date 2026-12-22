import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: true, loads: 0, report: null as unknown }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => { if (!h.admin) throw new Error("NEXT_NOT_FOUND"); } }));
vi.mock("@/lib/ops/job-health/report", () => ({ loadJobHealthReport: async () => { h.loads += 1; return h.report; } }));

import JobHealthPage from "@/app/admin/job-health/page";
import JobHealthLoading from "@/app/admin/job-health/loading";
import { JobHealthView } from "@/app/admin/job-health/job-health-view";
import type { JobHealthReport, JobHealthRow } from "@/lib/ops/job-health/report";

const NOW = "2026-12-22T14:00:00.000Z";
const row = (over: Partial<JobHealthRow> = {}): JobHealthRow => ({
  key: "lead-alerts", label: "New lead emails", does: "Emails Hone about demo requests.", state: "ok", what: null, next: null,
  lastRunAt: "2026-12-22T13:00:00.000Z", nextRunAt: "2026-12-23T13:00:00.000Z", waiting: { one: "email", many: "emails" }, left: 0, history: [0, 0], alertOpen: false, ...over,
});
const report = (over: Partial<JobHealthReport> = {}): JobHealthReport => ({ checkedAt: NOW, records: "ok", alertsOn: false, jobs: [row()], ...over });
const text = (r: JobHealthReport, unwatched: string[] = []) =>
  renderToStaticMarkup(createElement(JobHealthView, { report: r, unwatched })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(() => Object.assign(h, { admin: true, loads: 0, report: report() }));

describe("who can open it", () => {
  it("refuses anyone who is not a Hone admin before anything is read", async () => {
    h.admin = false;
    await expect(JobHealthPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.loads).toBe(0);
  });
  it("opens for a Hone admin", async () => {
    expect(renderToStaticMarkup(await JobHealthPage())).toContain("Every job is working.");
  });
});

describe("what it says", () => {
  it("an empty queue is plain and draws no chart", () => {
    expect(text(report())).toContain("0 emails");
    expect(renderToStaticMarkup(createElement(JobHealthView, { report: report(), unwatched: [] }))).not.toContain("Left after each");
  });
  it("a missed job and one falling behind read differently, and hide the all-clear", () => {
    const out = text(report({ jobs: [row({ state: "not_running", what: "It has not run for 30 hours." }), row({ key: "calendar-sync", state: "behind", what: "Work is piling up.", left: 9, history: [3, 9], alertOpen: true })] }));
    expect(out).toContain("Did not run");
    expect(out).toContain("Falling behind");
    expect(out).toContain("2 jobs");
    expect(out).toContain("See the alert");
    expect(out).not.toContain("Every job is working.");
  });
  it("an unknown count is never shown as zero", () => {
    const out = text(report({ jobs: [row({ state: "uncounted", left: null, history: [] })] }));
    expect(out).toContain("Not counted");
    expect(out).not.toContain("Not counted yet");
    expect(out).not.toContain("0 emails");
    expect(out).not.toMatch(/Working|Every job/);
  });
  it("a job that has never run has nothing counted yet", () => {
    expect(text(report({ jobs: [row({ state: "no_record", lastRunAt: null, left: null, history: [] })] }))).toContain("Not counted yet");
  });
  it("a job that is running now is not called working or free of problems", () => {
    const out = text(report({ jobs: [row({ state: "running", alertOpen: true })] }));
    expect(out).toContain("Running now");
    expect(out).toContain("See the alert");
    expect(out).not.toMatch(/Working|Every job|No problem found/);
  });
  it("does not say a switched off job ran on time", () => {
    const out = text(report({ jobs: [row(), row({ key: "calendar-sync", state: "off" })] }));
    expect(out).toContain("Every job that is switched on is working.");
    expect(out).not.toContain("Every job is working.");
  });
  it("unreadable records are an error, and nothing is called working", () => {
    const out = text(report({ records: "unreadable", jobs: [row({ state: "unreadable", lastRunAt: null, left: null, history: [] })] }));
    expect(out).toContain("The job records could not be read.");
    expect(out).toContain("Not known");
    expect(out).not.toMatch(/Working|Every job is working/);
  });
  it("a job still waiting for its first run is not called working", () => {
    const out = text(report({ jobs: [row({ state: "no_record", lastRunAt: null, left: null, history: [] })] }));
    expect(out).toContain("Waiting for its first run");
    expect(out).not.toContain("Every job is working.");
  });
  it("names scheduled jobs that are not checked, and whether alerts are on", () => {
    expect(text(report(), ["/api/cron/new-job"])).toContain("/api/cron/new-job");
    expect(text(report())).toContain("Alerts for these checks are off.");
    expect(text(report({ alertsOn: true }))).toContain("Alerts are on.");
  });
  it("has a loading shape", () => {
    expect(renderToStaticMarkup(createElement(JobHealthLoading))).toContain("Loading the jobs");
  });
});
