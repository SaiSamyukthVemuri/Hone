import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adminQuery, closePool, userQuery } from "./helpers/harness";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { JOB_HEALTH_EVENT, type JobStates } from "@/lib/ops/job-health/alerts";
import { ALL_JOBS } from "@/lib/ops/job-health/jobs";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
const EVENTS = Object.values(JOB_HEALTH_EVENT);
let alerts: typeof import("@/lib/ops/job-health/alerts");
let measure: typeof import("@/lib/ops/job-health/measure");
let workerWasOn: boolean | null = null;

const clear = () => adminQuery("delete from public.ops_alerts where event = any($1)", [EVENTS]);

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  alerts = await import("@/lib/ops/job-health/alerts");
  measure = await import("@/lib/ops/job-health/measure");
  const { rows } = await adminQuery("select worker_enabled from public.calendar_sync_control where id = true");
  workerWasOn = (rows[0]?.worker_enabled as boolean | undefined) ?? null;
});
beforeEach(clear);
afterAll(async () => {
  await clear();
  if (workerWasOn === null) await adminQuery("delete from public.calendar_sync_control where id = true");
  else await adminQuery("update public.calendar_sync_control set worker_enabled = $1 where id = true", [workerWasOn]);
  process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = saved.key;
  await closePool();
});

describe("job health against the real schema", () => {
  it.each(["drain-profile-photo-deletions", "lead-alerts", "calendar-sync"] as const)("%s: the count is readable, so it is a number and never unknown", async (key) => {
    await adminQuery("insert into public.calendar_sync_control (id, worker_enabled) values (true, true) on conflict (id) do update set worker_enabled = true");
    const measured = await measure.measureRun(key, { status: 200, body: { ok: true, outcome: "ok", timed_out: false, record_rejected: 0 } });
    expect(measured?.outcome).toBe("ok");
    expect(measured?.left).toEqual(expect.any(Number));
  });

  it("raises one alert, does not raise it twice, closes it on recovery, and members cannot read it", async () => {
    const now = Date.now();
    const since = new Date(now - 3_600_000).toISOString();
    const states = Object.fromEntries(ALL_JOBS.map((job) => [job.key, { kind: "unreadable" }])) as JobStates;
    states["sweep-note-drafts"] = { kind: "failing", since, runs: 2, unfinished: false };
    const check = async () => alerts.applyJobAlertPlan(alerts.planJobAlerts(states, (await alerts.readJobAlerts(now))!), now);
    const stored = async () => (await adminQuery("select event, studio_id, client_id, resolved_at, resolution_note, safe_details from public.ops_alerts where event = any($1)", [EVENTS])).rows;

    await check();
    await check();
    expect(await stored()).toMatchObject([{ event: "job_health_failing", studio_id: null, client_id: null, resolved_at: null, safe_details: { job: "sweep-note-drafts" } }]);
    // 0451 removed the table grant entirely, even for an authenticated member.
    await expect(userQuery("00000000-0000-4000-8000-000000000033", "select id from public.ops_alerts where event = any($1)", [EVENTS]))
      .rejects.toMatchObject({ code: "42501" });

    states["sweep-note-drafts"] = { kind: "ok" };
    await check();
    const [row] = await stored();
    expect(row.resolved_at).not.toBeNull();
    expect(row.resolution_note).toContain("working again");
  });
});
