import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  WAITLIST_BATCH_CRON_PATH,
  WAITLIST_BATCH_DAILY_FALLBACK_SCHEDULE,
  WAITLIST_BATCH_EXTERNAL_SCHEDULE,
} from "@/lib/cron/waitlist-batch-schedule";

const vercel = (JSON.parse(readFileSync("vercel.json", "utf8")) as { crons?: { path: string; schedule: string }[] }).crons ?? [];
const docs = readFileSync("docs/08_EMAIL_SMS_AND_CRON.md", "utf8");
const row = docs.split("\n").find((l) => l.startsWith(`| \`${WAITLIST_BATCH_CRON_PATH}\``)) ?? "";

describe("the waitlist batch schedule is active: daily fallback in vercel.json, 15-minute external job (PD-P19-01)", () => {
  it("declares a 15-minute external cadence and a daily fallback for the batch route", () => {
    expect(WAITLIST_BATCH_CRON_PATH).toBe("/api/cron/waitlist-invitation-batches");
    expect(WAITLIST_BATCH_EXTERNAL_SCHEDULE).toBe("*/15 * * * *");
    expect(WAITLIST_BATCH_DAILY_FALLBACK_SCHEDULE).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });
  it("vercel.json schedules the batch route once, at the declared daily fallback (activated with the operator's approval)", () => {
    expect(vercel.filter((c) => c.path === WAITLIST_BATCH_CRON_PATH).map((c) => c.schedule)).toEqual([WAITLIST_BATCH_DAILY_FALLBACK_SCHEDULE]);
  });
  it("vercel.json never carries the 15-minute cadence for the batch route (the plan rejects */N at deploy), so it can only be external", () => {
    for (const c of vercel.filter((x) => x.path === WAITLIST_BATCH_CRON_PATH)) expect(c.schedule).not.toMatch(/\*\//);
  });
  it("the schedule table records both cadences and that the schedule is active", () => {
    expect(row).toContain(WAITLIST_BATCH_EXTERNAL_SCHEDULE);
    expect(row).toContain(WAITLIST_BATCH_DAILY_FALLBACK_SCHEDULE);
    expect(row).toContain("lib/cron/waitlist-batch-schedule.ts");
    expect(row).toMatch(/ACTIVE/);
    expect(row).not.toMatch(/NOT ACTIVE/);
  });
});
