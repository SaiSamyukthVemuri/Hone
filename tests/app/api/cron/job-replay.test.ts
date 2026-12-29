import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "@/tests/helpers/replay";
import { fakeLeadAlertDb } from "@/tests/lib/platform-leads/helpers/fake-transports";
import { GET as leadAlerts } from "@/app/api/cron/lead-alerts/route";
import { GET as invitationBatches } from "@/app/api/cron/waitlist-invitation-batches/route";
import { GET as sweepDrafts } from "@/app/api/cron/sweep-note-drafts/route";
import { GET as noShowCheck } from "@/app/api/cron/no-show-check/route";
import { GET as materialize } from "@/app/api/cron/materialize-recurring-breaks/route";
import { GET as sync } from "@/app/api/cron/calendar-sync/route";
import { GET as reconcile } from "@/app/api/cron/calendar-reconcile/route";

const h = vi.hoisted(() => ({
  admin: vi.fn(), send: vi.fn(), deliver: vi.fn(), handle: vi.fn(),
  redis: vi.fn(), prune: vi.fn(), heartbeat: vi.fn(),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderSchedulerHealthAlert: vi.fn() }));
vi.mock("@/lib/waitlist/retention-run", () => ({ checkRetentionHealthForCron: vi.fn() }));
vi.mock("@/lib/waitlist/over-invite-deliver", () => ({ deliverIssued: h.deliver }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.invalid" }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "test@example.invalid", getResendTransport: () => ({ emails: { send: h.send } }),
}));
vi.mock("@/lib/google-calendar/sync/handler", () => ({ handleCalendarSyncJob: h.handle }));
vi.mock("@/lib/google-calendar/sync/worker-heartbeat", () => ({ recordWorkerRun: vi.fn() }));
vi.mock("@/lib/google-calendar/sync/upstash", async (load) => ({
  ...await load<typeof import("@/lib/google-calendar/sync/upstash")>(), ownershipRedisFromEnv: h.redis,
}));
vi.mock("@/lib/google-calendar/sync/reconcile-store", () => ({
  createSupabaseReconcileStore: () => ({ listEligibleStudioIds: async () => [] }),
  createReconcileObservability: () => ({}), pruneMetricEvents: h.prune,
}));
vi.mock("@/lib/google-calendar/sync/reconcile-heartbeat", async (load) => ({
  ...await load<typeof import("@/lib/google-calendar/sync/reconcile-heartbeat")>(),
  recordReconcileRun: h.heartbeat, sweepCalendarDeadRowAlerts: async () => ({ outcome: "completed" }),
}));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "synthetic-cron");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.resetAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

function run(path: string, handler: (req: Request) => Promise<Response>) {
  return replayPair(async () => {
    const response = await handler(new Request(`https://example.invalid/api/cron/${path}`, {
      headers: { authorization: "Bearer synthetic-cron" },
    }));
    expect(response.ok).toBe(true);
    return response.json();
  });
}

it("lead-alerts claims and delivers one lead once", async () => {
  vi.stubEnv("LEAD_ALERT_RECIPIENTS", "ops@hone.example");
  vi.stubEnv("ADMIN_EMAILS", "ops@hone.example");
  const db = fakeLeadAlertDb();
  const id = "8f0c2b7e-5d1a-4a2b-9c3d-4e5f6a7b8c9d";
  db.add(id);
  h.admin.mockReturnValue(db.client);
  h.send.mockResolvedValue({ data: { id: "msg-1" }, error: null });
  const results = await run("lead-alerts", leadAlerts);
  expect(results.map((r) => r.accepted).sort()).toEqual([0, 1]);
  expect(h.send).toHaveBeenCalledTimes(1);
  expect(db.alert(id).status).toBe("accepted");
});

it("waitlist-invitation-batches delivers and settles the claimed item only", async () => {
  const queue = [{
    item_id: "item", entry_id: "entry", studio_id: "studio", actor_user_id: "actor",
    service_id: "service", ttl_hours: 24,
  }];
  const settled: unknown[] = [];
  h.admin.mockReturnValue({
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "claim_waitlist_batch_items") return { data: queue.splice(0) };
      if (name === "admit_new_client_waitlist_entry") return { data: [{
        result: "admitted", invitation_id: "invite", raw_token: "synthetic",
        issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString(),
      }] };
      if (name !== "settle_waitlist_batch_item") throw new Error(name);
      settled.push(args);
      return { data: "settled" };
    },
  });
  h.deliver.mockResolvedValue("accepted");
  const results = await run("waitlist-invitation-batches", invitationBatches);
  expect(results.map((r) => r.sent).sort()).toEqual([0, 1]);
  expect(h.deliver).toHaveBeenCalledTimes(1);
  expect(settled).toEqual([expect.objectContaining({ p_item_id: "item", p_outcome: "sent", p_expected_invitation_id: "invite" })]);
});

it("sweep-note-drafts reports only the drafts removed by each RPC", async () => {
  const expired = ["draft"];
  const rpc = vi.fn(async (name: string) => {
    expect(name).toBe("sweep_client_note_drafts");
    return { data: expired.splice(0).length };
  });
  h.admin.mockReturnValue({ rpc });
  const results = await run("sweep-note-drafts", sweepDrafts);
  expect(results.map((r) => r.removed).sort()).toEqual([0, 1]);
  expect(rpc).toHaveBeenCalledTimes(2);
});

it("materialize-recurring-breaks sends the same rule and horizon to the idempotent RPC", async () => {
  const rule = { id: "rule", studio_id: "studio", studio: { timezone: "UTC" } };
  const rpc = vi.fn(async () => ({ error: null }));
  h.admin.mockReturnValue({
    from: () => ({ select: () => ({ eq: async () => ({ data: [rule] }) }) }), rpc,
  });
  const results = await run("materialize-recurring-breaks", materialize);
  expect(results.map((r) => r.succeeded)).toEqual([1, 1]);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledWith("materialize_recurring_break_rule", {
    p_rule_id: rule.id, p_horizon_end: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  });
  expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
});

it("no-show-check remains disabled on replay", async () => {
  const results = await run("no-show-check", noShowCheck);
  for (const result of results) expect(result).toMatchObject({ disabled: true, marked: 0, followups_sent: 0 });
  expect(h.admin).not.toHaveBeenCalled();
});

it("calendar-sync handles and settles a single queue claim once", async () => {
  const jobs = [{ id: "job", studio_id: "studio", connection_id: "connection", op_type: "event.create", claim_token: "lease" }];
  const settled: unknown[] = [];
  h.admin.mockReturnValue({
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "claim_calendar_sync_op") return { data: jobs.splice(0) };
      if (name !== "record_calendar_sync_result") throw new Error(name);
      settled.push(args);
      return { data: "done" };
    },
  });
  h.handle.mockResolvedValue({ code: "ok" });
  await run("calendar-sync", sync);
  expect(h.handle).toHaveBeenCalledTimes(1);
  expect(settled).toEqual([expect.objectContaining({ p_id: "job", p_claim_token: "lease", p_ok: true })]);
});

it("calendar-reconcile runs maintenance once and skips the invocation that lost the lease", async () => {
  const locks = new Set<string>();
  h.redis.mockReturnValue({
    async set(key: string) {
      if (locks.has(key)) return null;
      locks.add(key);
      return "OK";
    },
    async get() { return null; },
    async eval(_script: string, [key]: string[]) { return Number(locks.delete(key)); },
  });
  h.prune.mockResolvedValue(1);
  const results = await run("calendar-reconcile", reconcile);
  expect(results.map((r) => r.outcome).sort()).toEqual(["ok", "skipped_held"]);
  expect(h.prune).toHaveBeenCalledTimes(1);
  expect(h.heartbeat).toHaveBeenCalledTimes(1);
  expect(locks.size).toBe(0);
});
