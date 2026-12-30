import { deploymentSchedules } from "@/tests/helpers/kappa-targets";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  APPOINTMENT_REMINDER_CRON_SCHEDULE,
  MATERIALIZE_RECURRING_BREAKS_CRON_SCHEDULE,
  windowCoversAllOffsets,
} from "@/lib/cron/reminder-schedule";
import {
  CALENDAR_RECONCILE_CRON_SCHEDULE,
  CALENDAR_SYNC_CRON_SCHEDULE,
} from "@/lib/cron/calendar-cron-schedule";
const ROOT = path.resolve(__dirname, "../..");
function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}
function codeOnly(src: string): string {
  return src.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
}
const VERCEL = deploymentSchedules(read("vercel.json")).production as {
  crons?: { path: string; schedule: string }[];
};
const ROUTE = read("app/api/cron/appointment-reminders/route.ts");
const ROUTE_CODE = codeOnly(ROUTE);
const QUERY = read("lib/cron/reminder-candidate-query.ts");
const QUERY_CODE = codeOnly(QUERY);
const TEXTING_CHECK = "/api/cron/sms-campaign-binding-sync";
const NO_SHOW = read("app/api/cron/no-show-check/route.ts");
describe("production cron contract alongside isolated Kappa", () => {
  const crons = VERCEL.crons ?? [];
  const byPath = new Map(crons.map((c) => [c.path, c.schedule]));
  it("schedules the daily materialize-recurring-breaks cron (allowed on every plan)", () => {
    expect(byPath.get("/api/cron/materialize-recurring-breaks")).toBe(
      MATERIALIZE_RECURRING_BREAKS_CRON_SCHEDULE,
    );
  });
  it("does NOT put appointment-reminders in vercel.json (sub-daily exceeds the current plan; fired by an external every-15m scheduler instead)", () => {
    expect(byPath.has("/api/cron/appointment-reminders")).toBe(false);
  });
  it("does NOT schedule no-show-check (intentionally disabled), and the route documents why", () => {
    expect(byPath.has("/api/cron/no-show-check")).toBe(false);
    expect(NO_SHOW).toMatch(/DISABLED|non-mutating/i);
  });
  it("crons is non-empty (no longer the empty `[]` that left every route unscheduled)", () => {
    expect(crons.length).toBeGreaterThanOrEqual(1);
  });
  it("schedules the daily calendar-reconcile cron at the canonical (daily) cadence", () => {
    expect(byPath.get("/api/cron/calendar-reconcile")).toBe(CALENDAR_RECONCILE_CRON_SCHEDULE);
    expect(CALENDAR_RECONCILE_CRON_SCHEDULE).toMatch(/^\d+ \d+ \* \* \*$/);
  });
  it("schedules the daily calendar-sync worker-drain cron at the canonical (daily) cadence, AFTER reconciliation", () => {
    expect(byPath.get("/api/cron/calendar-sync")).toBe(CALENDAR_SYNC_CRON_SCHEDULE);
    expect(CALENDAR_SYNC_CRON_SCHEDULE).toMatch(/^\d+ \d+ \* \* \*$/);
    const rMin = Number(CALENDAR_RECONCILE_CRON_SCHEDULE.split(" ")[0]);
    const wMin = Number(CALENDAR_SYNC_CRON_SCHEDULE.split(" ")[0]);
    expect(wMin).toBeGreaterThan(rMin);
  });
  it("registers no sub-daily calendar cron (the plan rejects `*/N` at deploy) and no duplicate paths", () => {
    for (const c of crons) {
      if (/calendar-(sync|reconcile)/.test(c.path)) {
        expect(c.schedule).not.toMatch(/\*\//);
      }
    }
    const paths = crons.map((c) => c.path).filter((p) => p !== TEXTING_CHECK);
    expect(paths.length).toBe(new Set(paths).size);
  });
  it("the pending messaging proposal asks Twilio about waiting numbers three times a day: each entry runs once a day, which every plan allows, and none share an hour", () => {
    expect(crons.some((c) => c.path === TEXTING_CHECK)).toBe(false);
    const proposed = deploymentSchedules(read("vercel.json")).proposal.crons;
    const schedules = proposed.filter((c) => c.path === TEXTING_CHECK).map((c) => c.schedule);
    expect(schedules).toEqual(["30 11 * * *", "30 17 * * *", "30 23 * * *"]);
  });
});
describe("the required reminder cadence covers the 2h window", () => {
  it("the documented */15 external cadence loses no appointment offsets; the old hourly assumption would", () => {
    const m = APPOINTMENT_REMINDER_CRON_SCHEDULE.match(/^\*\/(\d+) \* \* \* \*$/);
    expect(m).not.toBeNull();
    const periodMin = Number(m![1]);
    expect(periodMin).toBe(15);
    expect(windowCoversAllOffsets("2h", periodMin)).toBe(true);
    expect(windowCoversAllOffsets("2h", 60)).toBe(false);
  });
});
describe("reminder route preserves claim-before-send, idempotency, and auth", () => {
  it("claims BEFORE sending and records the result AFTER", () => {
    // SMS-03: the generation-aware claim, then the pre-send currency check, then the send, then the record.
    const claimIdx = ROUTE_CODE.indexOf("claimAppointmentReminder(admin, {");
    const currentIdx = ROUTE_CODE.indexOf("reminderClaimIsCurrent(admin, held)");
    const sendIdx = ROUTE_CODE.indexOf("const result = await dispatch()");
    const recordIdx = ROUTE_CODE.indexOf("recordAppointmentReminder(admin, held, result.ok)");
    expect(claimIdx).toBeGreaterThan(-1);
    expect(currentIdx).toBeGreaterThan(claimIdx);
    expect(sendIdx).toBeGreaterThan(currentIdx);
    expect(recordIdx).toBeGreaterThan(sendIdx);
  });
  it("re-checks appointment status immediately before send in BOTH the email and SMS passes (cancellation race)", () => {
    const reChecks = ROUTE_CODE.match(/\.status !== "confirmed"/g) ?? [];
    expect(reChecks.length).toBeGreaterThanOrEqual(2);
  });
  it("alerts the operator when a reminder exhausts max attempts (safe metadata only)", () => {
    expect(ROUTE_CODE).toMatch(/reminder_send_exhausted/);
    expect(ROUTE_CODE).toMatch(/alertIfReminderExhausted\(/);
    const start = ROUTE_CODE.indexOf("async function alertIfReminderExhausted");
    const end = ROUTE_CODE.indexOf("async function ", start + 1);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = ROUTE_CODE.slice(start, end);
    expect(body).toMatch(/reminder_type/);
    expect(body).toMatch(/attempt_count/);
    expect(body).not.toMatch(/client|cancellation_token|result\.error|\.notes/i);
  });
  it("keeps the CRON_SECRET bearer auth gate and adds no payment/stripe calls", () => {
    expect(ROUTE_CODE).toMatch(/isAuthorizedCronRequest\(req\)/);
    expect(ROUTE_CODE).not.toMatch(/paymentIntents|stripe|charges\.create/i);
  });
});
describe("reminder route stays bounded per run (PR OPS-01)", () => {
  it("declares an explicit per-run cap of 50", () => {
    expect(QUERY).toMatch(/const PER_RUN_LIMIT = 50;/);
  });
  it("actually applies the cap to the window query (not just declares it)", () => {
    expect(QUERY_CODE).toMatch(/\.limit\(Math\.min\(PER_RUN_LIMIT, opts\.limit\)\)/);
  });
  it("the only numeric-literal limits are single-row lookups, never the window cap", () => {
    const numericLimits = (ROUTE_CODE + QUERY_CODE).match(/\.limit\(\s*\d+\s*\)/g) ?? [];
    for (const call of numericLimits) {
      expect(call.replace(/\s+/g, "")).toBe(".limit(1)");
    }
  });
  it("keeps the 3-strike attempt cap and applies it to the query", () => {
    expect(QUERY).toMatch(/const MAX_ATTEMPTS = 3;/);
    expect(QUERY_CODE).toMatch(/\.lt\(opts\.attemptsColumn, MAX_ATTEMPTS\)/);
  });
  it("orders the window by starts_at so the cap takes the soonest appointments", () => {
    expect(QUERY_CODE).toMatch(/\.order\("starts_at", \{ ascending: true \}\)/);
  });
});
describe("an unauthorized reminder invocation is side-effect free (PR OPS-01)", () => {
  it("the auth gate is the first statement of GET, before any work", () => {
    const handler = ROUTE.slice(ROUTE.indexOf("export async function GET"));
    const gate = handler.indexOf("isAuthorizedCronRequest(req)");
    expect(gate).toBeGreaterThan(-1);
    for (const sideEffect of [
      "createAdminClient(",
      "claimEmailSendOutcome(",
      "recordEmailResult(",
      "recordReminderRunSuccess(",
      "sendReminderPass(",
      "sendSmsReminderPass(",
      "sendIntakeReminderPass(",
    ]) {
      const at = handler.indexOf(sideEffect);
      if (at > -1) expect(at).toBeGreaterThan(gate);
    }
  });
  it("returns 401 without recording an ops alert or a heartbeat", () => {
    const handler = ROUTE.slice(ROUTE.indexOf("export async function GET"));
    const unauthorizedBlock = handler.slice(0, handler.indexOf("const startedAt"));
    expect(unauthorizedBlock).toMatch(/status: 401/);
    expect(unauthorizedBlock).not.toMatch(/recordOpsAlert|recordReminderRunSuccess/);
  });
});
