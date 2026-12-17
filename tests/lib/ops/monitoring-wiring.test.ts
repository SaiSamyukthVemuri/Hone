import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  messages: [] as Array<{ message: string; context: Record<string, unknown> }>,
  order: [] as string[],
  chartSignals: [] as string[],
}));
vi.mock("@sentry/nextjs", () => ({
  captureMessage: (message: string, context: Record<string, unknown>) => { h.order.push("sentry"); h.messages.push({ message, context }); return "event"; },
  captureCheckIn: () => "check-in",
  flush: async () => true,
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  from: () => ({ insert: async () => { h.order.push("insert"); return { error: { code: "XX000", message: "down" } }; } }),
}) }));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: async () => { h.order.push("email"); throw new Error("email down"); } }));
vi.mock("@/lib/sessions/chart-save-signal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sessions/chart-save-signal")>()),
  reportChartSaveFailure: (code: string) => { h.chartSignals.push(code); },
}));

import { recordOpsAlert, recordOpsAlertDurably } from "@/lib/ops/alerts";
import { mapBlockCommandError } from "@/lib/sessions/block-command-errors";

beforeEach(() => { h.messages = []; h.order = []; h.chartSignals = []; vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("critical ops alerts reach Sentry independently of the database and the email", () => {
  it("with the flag on, a critical alert is forwarded even when the insert and the email both fail", async () => {
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "1");
    await recordOpsAlertDurably({ severity: "critical", event: "cron_route_failed", message: "Reminder run failed for Jane Sentinel", route: "/api/cron/appointment-reminders", safeDetails: { note: "Jane Sentinel" } });
    expect(h.order).toContain("sentry");
    expect(h.messages).toHaveLength(1);
    expect(JSON.stringify(h.messages)).not.toContain("Jane");
  });
  it("the plain recordOpsAlert path that the new signals use forwards too", async () => {
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "1");
    await recordOpsAlert({ severity: "critical", event: "stripe_webhook_signature_failing", message: "m", route: "/api/stripe/webhook" });
    expect(h.messages.map((m) => (m.context.tags as Record<string, string>).ops_event)).toEqual(["stripe_webhook_signature_failing"]);
  });
  it("warnings are not forwarded, and nothing is forwarded with the flag off", async () => {
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "1");
    await recordOpsAlertDurably({ severity: "warning", event: "reminder_scan_incomplete", message: "m" });
    vi.stubEnv("HONE_OPS_ALERT_SENTRY", "");
    await recordOpsAlertDurably({ severity: "critical", event: "cron_route_failed", message: "m" });
    expect(h.messages).toEqual([]);
  });
});

describe("an unmapped chart save error raises the enum-only signal", () => {
  it("unmapped errors report their database error class; mapped ones do not", () => {
    mapBlockCommandError({ message: "something unexpected about Jane Sentinel", code: "XX000" });
    mapBlockCommandError({ message: "An authenticated practitioner is required." });
    expect(h.chartSignals).toEqual(["XX000"]);
  });
});
