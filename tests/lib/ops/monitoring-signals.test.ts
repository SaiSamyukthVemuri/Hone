import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({
  checkIns: [] as Array<{ checkIn: Record<string, unknown>; config?: Record<string, unknown> }>,
  messages: [] as Array<{ message: string; context: Record<string, unknown> }>,
  flushes: 0,
}));
vi.mock("@sentry/nextjs", () => ({
  captureCheckIn: (checkIn: Record<string, unknown>, config?: Record<string, unknown>) => {
    sentry.checkIns.push({ checkIn, config });
    return `check-in-${sentry.checkIns.length}`;
  },
  captureMessage: (message: string, context: Record<string, unknown>) => { sentry.messages.push({ message, context }); return "event"; },
  flush: async () => { sentry.flushes++; return true; },
}));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: (req: Request) => req.headers.get("authorization") === "Bearer synthetic" }));

import { CRON_MONITORS, monitorCron } from "@/lib/ops/cron-monitor";
import { forwardCriticalOpsAlertToSentry } from "@/lib/ops/alert-sentry";
import { countMissedEmailReminders, missedReminderAlert, missedReminderSlice } from "@/lib/cron/missed-reminders";
import { reminderFailureAlerts } from "@/lib/cron/reminder-failure-signals";
import { createStripeSignatureFailureSignal } from "@/lib/billing/stripe-signature-alert";
import { chartSaveFailureAlert } from "@/lib/sessions/chart-save-signal";
import { APPOINTMENT_REMINDER_CRON_SCHEDULE } from "@/lib/cron/reminder-schedule";

const authorized = () => new Request("https://example.invalid/api/cron/x", { headers: { authorization: "Bearer synthetic" } });
const FLAGS = ["HONE_SENTRY_CRON_MONITORS", "HONE_OPS_ALERT_SENTRY", "HONE_SILENT_FAILURE_SIGNALS"] as const;

beforeEach(() => { sentry.checkIns = []; sentry.messages = []; sentry.flushes = 0; for (const f of FLAGS) vi.stubEnv(f, ""); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("Sentry cron check-ins", () => {
  it("every scheduled cron has a monitor, on the schedule that actually runs it", () => {
    const vercel = JSON.parse(readFileSync(path.join(process.cwd(), "vercel.json"), "utf8")) as { crons: Array<{ path: string; schedule: string }> };
    const expected = Object.fromEntries([
      ...vercel.crons.map((c) => [c.path.replace("/api/cron/", ""), c.schedule]),
      ["appointment-reminders", APPOINTMENT_REMINDER_CRON_SCHEDULE],
    ]);
    expect(Object.fromEntries(Object.entries(CRON_MONITORS).map(([slug, m]) => [slug, m.schedule]))).toEqual(expected);
  });
  it("every monitored route exports GET through the monitor", () => {
    for (const slug of Object.keys(CRON_MONITORS)) {
      const source = readFileSync(path.join(process.cwd(), "app/api/cron", slug, "route.ts"), "utf8");
      expect(source, slug).toMatch(new RegExp(`export async function GET\\(req: Request\\) \\{\\n  return monitorCron\\("${slug}", req, async \\(\\) => \\{`));
    }
  });
  it("off by default: no check-in is sent", async () => {
    expect((await monitorCron("lead-alerts", authorized(), async () => new Response(null, { status: 200 }))).status).toBe(200);
    expect(sentry.checkIns).toEqual([]);
  });
  it("on: an authorized run checks in as in progress, then ok with its duration and the monitor's schedule", async () => {
    vi.stubEnv("HONE_SENTRY_CRON_MONITORS", "1");
    await monitorCron("lead-alerts", authorized(), async () => new Response(null, { status: 200 }));
    expect(sentry.checkIns.map((c) => c.checkIn.status)).toEqual(["in_progress", "ok"]);
    expect(sentry.checkIns[1].checkIn).toMatchObject({ monitorSlug: "lead-alerts", checkInId: "check-in-1" });
    expect(typeof sentry.checkIns[1].checkIn.duration).toBe("number");
    expect(sentry.checkIns[0].config).toMatchObject({ schedule: { type: "crontab", value: CRON_MONITORS["lead-alerts"].schedule }, timezone: "UTC" });
    expect(sentry.flushes).toBe(1);
  });
  it("a failed or throwing run checks in as an error", async () => {
    vi.stubEnv("HONE_SENTRY_CRON_MONITORS", "1");
    await monitorCron("lead-alerts", authorized(), async () => new Response(null, { status: 500 }));
    await expect(monitorCron("lead-alerts", authorized(), async () => { throw new Error("synthetic"); })).rejects.toThrow("synthetic");
    expect(sentry.checkIns.filter((c) => c.checkIn.status !== "in_progress").map((c) => c.checkIn.status)).toEqual(["error", "error"]);
  });
  it("a run that answers 2xx but reports ok: false in its body checks in as an error", async () => {
    vi.stubEnv("HONE_SENTRY_CRON_MONITORS", "1");
    const json = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    await monitorCron("calendar-reconcile", authorized(), json({ ok: false, outcome: "degraded" }));
    await monitorCron("materialize-recurring-breaks", authorized(), json({ ok: false, failures: [] }));
    await monitorCron("calendar-reconcile", authorized(), json({ ok: true, outcome: "skipped_held" }, 202));
    await monitorCron("lead-alerts", authorized(), async () => new Response("not json", { status: 200 }));
    expect(sentry.checkIns.filter((c) => c.checkIn.status !== "in_progress").map((c) => c.checkIn.status)).toEqual(["error", "error", "ok", "ok"]);
  });
  it("the body is still readable by the caller after the monitor inspects it", async () => {
    vi.stubEnv("HONE_SENTRY_CRON_MONITORS", "1");
    const res = await monitorCron("lead-alerts", authorized(), async () => new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "content-type": "application/json" } }));
    expect(await res.json()).toEqual({ ok: false });
  });
  it("an unauthorized request never checks in, so outsiders cannot mark a job healthy or failed", async () => {
    vi.stubEnv("HONE_SENTRY_CRON_MONITORS", "1");
    const run = vi.fn(async () => new Response(null, { status: 401 }));
    await monitorCron("lead-alerts", new Request("https://example.invalid/api/cron/x"), run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(sentry.checkIns).toEqual([]);
  });
  it("detects a missed run within 15 minutes of its due time", () => {
    for (const m of Object.values(CRON_MONITORS)) expect(m.checkinMargin).toBeLessThanOrEqual(15);
  });
  it("the reminder monitor tolerates one incomplete run before raising an issue", () => {
    expect(CRON_MONITORS["appointment-reminders"].failureIssueThreshold).toBe(2);
  });
});

describe("Sentry as a second channel for critical alerts", () => {
  it("off by default", async () => {
    await forwardCriticalOpsAlertToSentry({ event: "cron_route_failed", route: "/api/cron/appointment-reminders" });
    expect(sentry.messages).toEqual([]);
  });
  it("on: a fixed message with only the event and route as tags, grouped by event", async () => {
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "1");
    await forwardCriticalOpsAlertToSentry({ event: "cron_route_failed", route: "/api/cron/appointment-reminders" });
    expect(sentry.messages).toEqual([{ message: "Hone critical ops alert", context: {
      level: "fatal", tags: { ops_event: "cron_route_failed", ops_route: "/api/cron/appointment-reminders" }, fingerprint: ["hone-ops-alert", "cron_route_failed"],
    } }]);
    expect(sentry.flushes).toBe(1);
  });
  it("an event or route that is not a plain identifier is replaced, never forwarded", async () => {
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "1");
    await forwardCriticalOpsAlertToSentry({ event: "Jane Doe missed", route: "/clients?q=Jane" });
    expect(sentry.messages[0].context.tags).toEqual({ ops_event: "unrecognized_event", ops_route: "unrecognized_route" });
  });
  it("a Sentry failure never throws into the alert path", async () => {
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "1");
    const nextjs = await import("@sentry/nextjs");
    vi.spyOn(nextjs, "captureMessage").mockImplementation(() => { throw new Error("sentry down"); });
    await expect(forwardCriticalOpsAlertToSentry({ event: "cron_route_failed", route: null })).resolves.toBeUndefined();
  });
});

describe("missed reminders", () => {
  const now = Date.parse("2027-01-12T12:00:00.000Z");
  it("each email kind's slice is the appointments whose window closed in the last interval, booked before it could be scanned", () => {
    expect(missedReminderSlice("24h", now, 15)).toEqual({ fromIso: "2027-01-13T10:45:00.000Z", untilIso: "2027-01-13T11:00:00.000Z", createdBeforeIso: "2027-01-12T11:30:00.000Z" });
    expect(missedReminderSlice("2h", now, 15)).toEqual({ fromIso: "2027-01-12T13:30:00.000Z", untilIso: "2027-01-12T13:45:00.000Z", createdBeforeIso: "2027-01-12T11:30:00.000Z" });
  });
  it("counts, per kind, confirmed unsent appointments of studios with that reminder on and clients with an email", async () => {
    const calls: Array<{ kind: string; ops: unknown[][] }> = [];
    const admin = {
      from: (table: string) => {
        const ops: unknown[][] = [];
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "is", "not", "gte", "lt", "lte", "abortSignal"]) q[m] = (...args: unknown[]) => { ops.push([m, ...args]); return q; };
        q.then = (resolve: (v: unknown) => unknown) => {
          const kind = ops.some((o) => o[0] === "is" && o[1] === "reminder_24h_sent_at") ? "24h" : "2h";
          calls.push({ kind, ops: [["from", table], ...ops] });
          return Promise.resolve({ count: kind === "24h" ? 2 : 0, error: null }).then(resolve);
        };
        return q;
      },
    };
    expect(await countMissedEmailReminders(admin as never, now, 15)).toEqual({ "24h": 2, "2h": 0 });
    const day = calls.find((c) => c.kind === "24h")!.ops;
    expect(day).toEqual(expect.arrayContaining([
      ["from", "appointments"],
      ["select", "id, studio:studios!inner(send_24h_reminders), client:clients!inner(email, archived_at)", { count: "exact", head: true }],
      ["eq", "status", "confirmed"],
      ["eq", "studio.send_24h_reminders", true],
      ["not", "client.email", "is", null],
      ["is", "client.archived_at", null],
      ["is", "reminder_24h_sent_at", null],
      ["gte", "starts_at", "2027-01-13T10:45:00.000Z"],
      ["lt", "starts_at", "2027-01-13T11:00:00.000Z"],
      ["lte", "created_at", "2027-01-12T11:30:00.000Z"],
    ]));
  });
  it("a count that fails reads as unknown, not zero", async () => {
    const admin = { from: () => { const q: Record<string, unknown> = {}; for (const m of ["select", "eq", "is", "not", "gte", "lt", "lte", "abortSignal"]) q[m] = () => q; q.then = (r: (v: unknown) => unknown) => Promise.resolve({ count: null, error: { code: "57014" } }).then(r); return q; } };
    expect(await countMissedEmailReminders(admin as never, now, 15)).toBeNull();
  });
  it("no alert when nothing was missed; a warning for a few; critical when ten or more", () => {
    expect(missedReminderAlert({ "24h": 0, "2h": 0 })).toBeNull();
    expect(missedReminderAlert({ "24h": 2, "2h": 1 })).toMatchObject({ severity: "warning", event: "reminder_missed", safeDetails: { reminder_24h_missed: 2, reminder_2h_missed: 1 } });
    expect(missedReminderAlert({ "24h": 7, "2h": 3 })?.severity).toBe("critical");
  });
});

describe("reminder send failure signals", () => {
  const stats = (attempted: number, failed: number) => ({ attempted, succeeded: attempted - failed, failed, skipped: 0, intakeCtaIncluded: 0 });
  const quiet = { reminder_24h: stats(10, 0), reminder_2h: stats(0, 0), sms_reminder_24h: stats(4, 1), sms_reminder_2h: stats(0, 0) };
  it("a healthy run raises nothing", () => {
    expect(reminderFailureAlerts(quiet, 0)).toEqual([]);
  });
  it("five or more failures making up at least half a pass is a critical provider failure", () => {
    const alerts = reminderFailureAlerts({ ...quiet, sms_reminder_2h: stats(8, 6) }, 0);
    expect(alerts).toEqual([expect.objectContaining({ severity: "critical", event: "reminder_send_failure_spike", safeDetails: { channel: "sms", reminder_kind: "2h", attempted: 8, failed: 6 } })]);
  });
  it("texts sent without a delivery record are a warning with their count", () => {
    expect(reminderFailureAlerts(quiet, 3)).toEqual([expect.objectContaining({ severity: "warning", event: "sms_sent_without_delivery_record", safeDetails: { texts_without_delivery_record: 3 } })]);
  });
});

describe("Stripe webhook signature failures", () => {
  function store() {
    const counts = new Map<string, number>();
    return { incrWithin: async (key: string) => { const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return n; } };
  }
  it("off by default", async () => {
    const record = vi.fn();
    const signal = createStripeSignatureFailureSignal({ store: store(), record });
    for (let i = 0; i < 5; i++) await signal("signature_invalid");
    expect(record).not.toHaveBeenCalled();
  });
  it("on: the third failure in a window raises one critical alert, and later ones in that window do not", async () => {
    vi.stubEnv("HONE_SILENT_FAILURE_SIGNALS", "1");
    const record = vi.fn(async () => undefined);
    const signal = createStripeSignatureFailureSignal({ store: store(), record });
    for (let i = 0; i < 6; i++) await signal("signature_invalid");
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]).toEqual([expect.objectContaining({ severity: "critical", event: "stripe_webhook_signature_failing", safeDetails: { reason: "signature_invalid", failures_in_window: 3 } })]);
  });
  it("a missing webhook secret alerts on the first failure", async () => {
    vi.stubEnv("HONE_SILENT_FAILURE_SIGNALS", "1");
    const record = vi.fn(async () => undefined);
    await createStripeSignatureFailureSignal({ store: store(), record })("secret_unavailable");
    expect(record).toHaveBeenCalledTimes(1);
  });
  it("without a counter store it stays silent rather than alerting on every request", async () => {
    vi.stubEnv("HONE_SILENT_FAILURE_SIGNALS", "1");
    const record = vi.fn();
    const signal = createStripeSignatureFailureSignal({ store: null, record });
    for (let i = 0; i < 5; i++) await signal("signature_invalid");
    expect(record).not.toHaveBeenCalled();
  });
});

describe("chart save failures", () => {
  it("carries only a database error class", () => {
    expect(chartSaveFailureAlert("23505")).toEqual({ severity: "warning", event: "chart_save_failed", message: "A chart save failed with an unexpected database error.", route: null, safeDetails: { db_error: "23505" } });
    expect(chartSaveFailureAlert("Jane's note text").safeDetails).toEqual({ db_error: "unknown" });
  });
});
