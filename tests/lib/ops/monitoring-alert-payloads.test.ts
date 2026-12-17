import { afterEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as unknown[]);
vi.mock("@sentry/nextjs", () => ({
  captureCheckIn: (...args: unknown[]) => { sent.push(args); return "check-in"; },
  captureMessage: (...args: unknown[]) => { sent.push(args); return "event"; },
  flush: async () => true,
}));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));

import type { OpsAlertInput } from "@/lib/ops/alerts";
import { withCronMonitor, CRON_MONITORS } from "@/lib/ops/cron-monitor";
import { forwardCriticalOpsAlertToSentry } from "@/lib/ops/alert-sentry";
import { missedReminderAlert } from "@/lib/cron/missed-reminders";
import { reminderFailureAlerts } from "@/lib/cron/reminder-failure-signals";
import { createStripeSignatureFailureSignal } from "@/lib/billing/stripe-signature-alert";
import { chartSaveFailureAlert } from "@/lib/sessions/chart-save-signal";

// Synthetic client and clinical text: none of it may reach an alert or Sentry.
const SENTINELS = ["Jane Sentinel", "jane.sentinel@example.invalid", "+1 604 555 0199", "laser burn on left cheek", "4b8f1c1e-6a52-4c0e-9f3e-000000000001"];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const EMAIL = /[^\s"]+@[^\s"]+\.[a-z]{2,}/i;
const PHONE = /\+?\d[\d\s().-]{7,}\d/;
const ENUM_VALUE = /^[A-Za-z0-9_]{1,40}$/;

const ALLOWED_DETAILS: Record<string, readonly string[]> = {
  reminder_missed: ["reminder_24h_missed", "reminder_2h_missed"],
  reminder_send_failure_spike: ["channel", "reminder_kind", "attempted", "failed"],
  sms_sent_without_delivery_record: ["texts_without_delivery_record"],
  stripe_webhook_signature_failing: ["reason", "failures_in_window"],
  chart_save_failed: ["db_error"],
};

function assertSafe(alert: OpsAlertInput) {
  expect(Object.keys(ALLOWED_DETAILS), "every new alert event is registered here").toContain(alert.event);
  for (const field of ["studioId", "clientId", "appointmentId", "stripeEventId", "stripePaymentIntentId", "manualFeeAttemptId"] as const) {
    expect(alert[field] ?? null, `${alert.event}.${field}`).toBeNull();
  }
  expect(Object.keys(alert.safeDetails ?? {}).every((k) => ALLOWED_DETAILS[alert.event].includes(k)), `${alert.event} detail keys`).toBe(true);
  for (const value of Object.values(alert.safeDetails ?? {})) {
    expect(typeof value === "number" || (typeof value === "string" && ENUM_VALUE.test(value)), `${alert.event} detail ${String(value)}`).toBe(true);
  }
  assertNoClientData(alert);
}
function assertNoClientData(payload: unknown) {
  const text = JSON.stringify(payload);
  for (const s of SENTINELS) expect(text).not.toContain(s);
  expect(text).not.toMatch(UUID);
  expect(text).not.toMatch(EMAIL);
  expect(text).not.toMatch(PHONE);
}

afterEach(() => { vi.unstubAllEnvs(); sent.length = 0; });

describe("no new alert or Sentry payload can carry client or clinical data", () => {
  it("every alert the new signals can build has only registered, numeric or enum details and no record ids", async () => {
    vi.stubEnv("HONE_SILENT_FAILURE_SIGNALS", "1");
    const alerts: OpsAlertInput[] = [];
    alerts.push(missedReminderAlert({ "24h": 3, "2h": 12 })!);
    const stats = (attempted: number, failed: number) => ({ attempted, succeeded: attempted - failed, failed, skipped: 0, intakeCtaIncluded: 0 });
    alerts.push(...reminderFailureAlerts({ reminder_24h: stats(9, 9), reminder_2h: stats(9, 9), sms_reminder_24h: stats(9, 9), sms_reminder_2h: stats(9, 9) }, 4));
    let n = 0;
    const signal = createStripeSignatureFailureSignal({ store: { incrWithin: async () => ++n }, record: async (a) => { alerts.push(a); } });
    for (let i = 0; i < 3; i++) await signal("signature_invalid");
    await createStripeSignatureFailureSignal({ store: { incrWithin: async () => 1 }, record: async (a) => { alerts.push(a); } })("secret_unavailable");
    for (const hostile of [...SENTINELS, "23505", "XX000"]) alerts.push(chartSaveFailureAlert(hostile));
    expect(new Set(alerts.map((a) => a.event))).toEqual(new Set(Object.keys(ALLOWED_DETAILS)));
    alerts.forEach(assertSafe);
  });

  it("Sentry check-ins and the second-channel message carry no client data, even when handed it", async () => {
    vi.stubEnv("HONE_SENTRY_CRON_MONITORS", "1");
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "1");
    for (const slug of Object.keys(CRON_MONITORS) as Array<keyof typeof CRON_MONITORS>) {
      await withCronMonitor(slug, async () => new Response(JSON.stringify({ client: SENTINELS[0] }), { status: 200 }))(new Request("https://example.invalid"));
    }
    for (const hostile of SENTINELS) await forwardCriticalOpsAlertToSentry({ event: hostile, route: `/clients/${hostile}` });
    expect(sent.length).toBeGreaterThan(SENTINELS.length);
    assertNoClientData(sent);
  });
});
