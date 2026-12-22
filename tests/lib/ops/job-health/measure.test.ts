import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ tables: {} as Record<string, { data?: unknown; count?: number | null; error?: unknown }>, asked: [] as string[] }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string) => (h.asked.push(fn), { data: null, error: null, ...h.tables[fn] }),
    from(table: string) {
      h.asked.push(table);
      const q = {
        select: (cols: string) => (h.asked.push(cols), q),
        eq: () => q,
        lte: (col: string) => (h.asked.push("lte " + col), q),
        in: (col: string, values: string[]) => (h.asked.push(col + " " + values.join("|")), q),
        maybeSingle: () => q,
        then: (resolve: (v: unknown) => void) => resolve({ data: null, count: null, error: null, ...h.tables[table] }),
      };
      return q;
    },
  }),
}));

import { measureRun } from "@/lib/ops/job-health/measure";
import { parseRun, reconcileRun, workerRun } from "@/lib/ops/job-health/run-log";

const AT = "2026-12-22T09:00:00.000Z";
beforeEach(() => { h.tables = {}; h.asked = []; });

describe("Google Calendar sync", () => {
  const ok = { status: 200, body: { ok: true, outcome: "ok", timed_out: false, record_rejected: 0 } };
  const on = { data: { worker_enabled: true } };
  it("is switched off while its own control is off", async () => {
    h.tables.calendar_sync_control = { data: { worker_enabled: false } };
    expect(await measureRun("calendar-sync", ok)).toEqual({ outcome: "off", left: null });
  });
  it("adds up what is waiting across studios, without reading which studios", async () => {
    h.tables = { calendar_sync_control: on, calendar_sync_queue_health: { data: [{ eligible_pending: 4 }, { eligible_pending: "3" }] } };
    expect(await measureRun("calendar-sync", ok)).toEqual({ outcome: "ok", left: 7 });
    expect(h.asked.join(" ")).not.toContain("studio_id");
  });
  it("counts changes that wait for a later retry, so an outage at Google is not an empty queue", async () => {
    h.tables = { calendar_sync_control: on, calendar_sync_queue_health: { data: [{ eligible_pending: 6 }] } };
    expect((await measureRun("calendar-sync", ok))?.left).toBe(6);
    expect(h.asked.filter((a) => a.startsWith("lte"))).toEqual([]);
  });
  it("running out of time with work left is not a failure, but a rejected write is", async () => {
    h.tables = { calendar_sync_control: on, calendar_sync_queue_health: { data: [{ eligible_pending: 9 }] } };
    const body = { ok: false, outcome: "degraded", timed_out: true, record_rejected: 0 };
    expect(await measureRun("calendar-sync", { status: 200, body })).toEqual({ outcome: "ok", left: 9 });
    expect((await measureRun("calendar-sync", { status: 200, body: { ...body, record_rejected: 1 } }))?.outcome).toBe("failed");
  });
  it("an unreadable queue is not known", async () => {
    h.tables = { calendar_sync_control: on, calendar_sync_queue_health: { error: { code: "57014" } } };
    expect(await measureRun("calendar-sync", ok)).toEqual({ outcome: "ok", left: null });
  });
});

describe("Google Calendar check", () => {
  const body = { ok: false, outcome: "degraded", coordinator_skipped: null, coordinator_lost: false, cursor_read_failed: false, cursor_persist_failed: false, intent_verify_failed: 0, studios_continuation_failed: 0, studios_deferred: 2, studios_truncated: 1, dead_row: { outcome: "completed" } };
  it("counts the studios it did not reach", async () => {
    expect(await measureRun("calendar-reconcile", { status: 200, body })).toEqual({ outcome: "ok", left: 3 });
  });
  it.each([{ cursor_persist_failed: true }, { coordinator_lost: true }, { intent_verify_failed: 1 }, { dead_row: { outcome: "error" } }])("a real fault stays a failure: %j", async (fault) => {
    expect((await measureRun("calendar-reconcile", { status: 200, body: { ...body, ...fault } }))?.outcome).toBe("failed");
  });
  it("keeps no record when another run already holds the work", async () => {
    expect(await measureRun("calendar-reconcile", { status: 202, body: { ok: true, outcome: "skipped_held" } })).toBeNull();
  });
});

describe("the other jobs", () => {
  const retention = { ok: true, remaining: 4, partialFailure: false };
  const sent = { sent: 1, failed: 0 };
  it("waitlist answers: adds both queues, and an unknown one makes the total unknown", async () => {
    expect(await measureRun("waitlist-decline-owner-email", { status: 200, body: { ok: true, ...sent, remaining: 2, retention } })).toEqual({ outcome: "ok", left: 6 });
    expect(await measureRun("waitlist-decline-owner-email", { status: 200, body: { ok: true, ...sent, remaining: -1, retention } })).toEqual({ outcome: "ok", left: null });
  });
  it("waitlist answers: emails that failed are left over, and a run that sent none of them failed", async () => {
    const answers = { ...retention, remaining: 0 };
    expect(await measureRun("waitlist-decline-owner-email", { status: 200, body: { ok: true, sent: 0, failed: 5, remaining: 0, retention: answers } })).toEqual({ outcome: "failed", left: 5 });
    expect(await measureRun("waitlist-decline-owner-email", { status: 200, body: { ok: true, sent: 9, failed: 1, remaining: 0, retention: answers } })).toEqual({ outcome: "ok", left: 1 });
  });
  it("waitlist answers: a failed erase is a failure even though the route answered 200", async () => {
    expect((await measureRun("waitlist-decline-owner-email", { status: 200, body: { ok: true, remaining: 0, retention: { ok: false } } }))?.outcome).toBe("failed");
    expect((await measureRun("waitlist-decline-owner-email", { status: 200, body: { ok: true, remaining: 0, retention: { ...retention, partialFailure: true } } }))?.outcome).toBe("failed");
  });
  it("profile photos: switched off is off, and asks for nothing", async () => {
    expect(await measureRun("drain-profile-photo-deletions", { status: 200, body: { ok: true, skipped: true } })).toEqual({ outcome: "off", left: null });
    expect(h.asked).toEqual([]);
  });
  it("lead emails: counts rows and reads no lead", async () => {
    h.tables.platform_lead_alerts = { count: 5 };
    expect(await measureRun("lead-alerts", { status: 200, body: { ok: true } })).toEqual({ outcome: "ok", left: 5 });
    expect(h.asked).toEqual(["platform_lead_alerts", "id", "status pending|sending"]);
  });
  it.each([
    ["every email was put off to a later retry", { retryScheduled: 3 }, "failed"],
    ["an email was refused for good", { accepted: 2, failed: 1 }, "failed"],
    ["email is not set up and leads are waiting", { blocked: "recipient_not_configured", blockedAlerts: 2 }, "failed"],
    ["one email waits for a retry and the others went out", { accepted: 2, retryScheduled: 1 }, "ok"],
    ["email is not set up and nothing is waiting", { blocked: "recipient_not_configured", blockedAlerts: 0 }, "ok"],
  ])("lead emails: %s", async (_name, summary, outcome) => {
    h.tables.platform_lead_alerts = { count: 3 };
    const body = { ok: true, accepted: 0, retryScheduled: 0, failed: 0, blockedAlerts: 0, ...summary };
    expect(await measureRun("lead-alerts", { status: 200, body })).toEqual({ outcome, left: 3 });
  });
  it("a job that threw, answered 500 or said ok:false has failed", async () => {
    expect((await measureRun("sweep-note-drafts", null))?.outcome).toBe("failed");
    expect((await measureRun("sweep-note-drafts", { status: 500, body: null }))?.outcome).toBe("failed");
    expect((await measureRun("materialize-recurring-breaks", { status: 200, body: { ok: false } }))?.outcome).toBe("failed");
  });
});

describe("the heartbeats that already exist", () => {
  it("are read as runs", () => {
    expect(workerRun({ at: AT, outcome: "ok" })).toEqual({ startedAt: AT, finishedAt: AT, outcome: "ok", left: null });
    expect(workerRun({ at: AT, outcome: "error" })?.outcome).toBe("failed");
    expect(reconcileRun(JSON.stringify({ at: AT, outcome: "degraded", studiosDeferred: 2, studiosTruncated: 0 }))).toMatchObject({ outcome: "ok", left: 2 });
    expect(reconcileRun({ at: AT, outcome: "degraded", studiosDeferred: 2, studiosTruncated: 0, cursorPersistFailed: true })?.outcome).toBe("failed");
  });
  it("a broken record is no record", () => {
    for (const bad of [null, "{", 3, [], { at: "soon", outcome: "ok" }]) expect(workerRun(bad)).toBeNull();
    expect(parseRun({ startedAt: AT, finishedAt: AT, outcome: "great", left: 1 })).toBeNull();
    expect(parseRun({ startedAt: AT, finishedAt: AT, outcome: "ok", left: -1 })?.left).toBeNull();
  });
});
