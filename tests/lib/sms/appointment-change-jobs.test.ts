import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/appointment-reminders/route";
import { scheduleAppointmentChangeSms } from "@/lib/sms/appointment-change-jobs";
import { createAdminClient } from "@/lib/supabase/admin-server";

const jobs = vi.hoisted(() => ({
  authorize: vi.fn(), after: vi.fn(), deliver: vi.fn(), scan: vi.fn(), lead: vi.fn(),
  heartbeat: vi.fn(), fence: vi.fn(), admin: vi.fn(),
}));
vi.mock("next/server", () => ({ NextResponse: Response, after: jobs.after }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: jobs.authorize }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.invalid" }));
vi.mock("@/lib/cron/reminder-scan-coordinator", () => ({
  runReminderScanBatch: jobs.scan, createUpstashReminderScanCoordinator: () => ({}),
}));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: jobs.heartbeat }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: jobs.admin }));
vi.mock("@/lib/sms/appointment-change-dispatch", () => ({ dispatchAppointmentChangeSms: jobs.deliver }));
vi.mock("@/lib/sms/twilio", () => ({ outboundSmsFence: jobs.fence }));
vi.mock("@/lib/sms/send-appointment", () => ({ createLedgerBudget: () => ({}) }));
vi.mock("@/lib/platform-leads/alert-delivery", () => ({
  recoverLeadAlertsOnReminderTrigger: jobs.lead, REMINDER_TRIGGER_LEAD_ALERT_REPORT_MS: 1_000,
}));

const call = () => GET(new Request("https://example.invalid/api/cron/appointment-reminders"));
const run = async () => {
  expect(jobs.after).toHaveBeenCalledOnce();
  await jobs.after.mock.calls[0][0]();
};
const db = {
  from: () => {
    const query = {
      select: () => query, eq: () => query, order: () => query, range: () => query,
      abortSignal: async () => ({ data: [], error: null }),
    };
    return query;
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2031-07-14T16:00:00Z"));
  vi.resetAllMocks();
  jobs.admin.mockReturnValue(db);
  jobs.authorize.mockReturnValue(true);
  jobs.fence.mockReturnValue({ allowed: true });
  jobs.scan.mockResolvedValue({ kind: "complete", coverageUnconfirmed: false });
  jobs.lead.mockResolvedValue({ ran: false, reason: "no_work" });
  jobs.heartbeat.mockResolvedValue(undefined);
  jobs.deliver.mockResolvedValue("idle");
});
afterEach(() => vi.useRealTimers());

describe("post-commit appointment change work", () => {
  it("only dispatches a named appointment, off the response, and never drains an unscoped queue", async () => {
    const admin = createAdminClient();
    const studioId = randomUUID();
    const appointmentId = randomUUID();
    scheduleAppointmentChangeSms(admin, null, appointmentId);
    scheduleAppointmentChangeSms(admin, studioId, "");
    expect(jobs.after).not.toHaveBeenCalled();
    scheduleAppointmentChangeSms(admin, studioId, appointmentId);
    expect(jobs.deliver).not.toHaveBeenCalled();
    jobs.deliver.mockRejectedValueOnce(new Error("offline"));
    await run();
    expect(jobs.deliver).toHaveBeenCalledExactlyOnceWith(db, { studioId, appointmentId });
  });

  it("leaves durable work for a later cron if after cannot be registered", () => {
    jobs.after.mockImplementationOnce(() => { throw new Error("response ended"); });
    expect(() => scheduleAppointmentChangeSms(createAdminClient(), randomUUID(), randomUUID())).not.toThrow();
    expect(jobs.deliver).not.toHaveBeenCalled();
  });

  it("does not claim work for an unauthorized trigger, a failed reminder scan or a fenced run", async () => {
    jobs.authorize.mockReturnValueOnce(false);
    expect((await call()).status).toBe(401);
    expect(jobs.admin).not.toHaveBeenCalled();
    jobs.scan.mockResolvedValueOnce({ kind: "unavailable", reason: "not_ready" });
    expect((await call()).status).toBe(500);
    jobs.fence.mockReturnValueOnce({ allowed: false });
    expect((await call()).status).toBe(200);
    expect(jobs.after).not.toHaveBeenCalled();
    expect(jobs.deliver).not.toHaveBeenCalled();
  });

  it("finishes reminder heartbeat and lead recovery independently and stops at idle", async () => {
    jobs.deliver.mockResolvedValueOnce("accepted").mockResolvedValueOnce("retry").mockResolvedValueOnce("idle");
    const response = await call();
    expect(response.status).toBe(200);
    expect(jobs.heartbeat).toHaveBeenCalledOnce();
    expect(jobs.lead).toHaveBeenCalledOnce();
    expect(jobs.deliver).not.toHaveBeenCalled();
    await run();
    expect(jobs.deliver.mock.calls).toEqual([[db, null], [db, null], [db, null]]);
    expect(await response.json()).toMatchObject({ ok: true, sms_reminder_2h: { attempted: 0 }, sms_reminder_24h: { attempted: 0 } });
  });

  it.each(["claim limit", "deadline", "unavailable", "thrown"])("stops a busy queue at the %s", async (limit) => {
    jobs.deliver.mockResolvedValue("accepted");
    if (limit === "deadline") jobs.deliver.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 25_000);
      return "accepted";
    });
    if (limit === "unavailable") jobs.deliver.mockResolvedValueOnce("unavailable");
    if (limit === "thrown") jobs.deliver.mockRejectedValueOnce(new Error("offline"));
    expect((await call()).status).toBe(200);
    await run();
    expect(jobs.deliver).toHaveBeenCalledTimes(limit === "claim limit" ? 8 : 1);
  });
});
