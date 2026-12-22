import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; event: string; severity: string; message: string; route: string | null; created_at: string; resolved_at: string | null; resolution_note: string | null; safe_details: Record<string, unknown>; studio_id: unknown; client_id: unknown };
const h = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  redisDown: false,
  rows: [] as Row[],
  alertsDown: false,
  photos: 0,
  photosDown: false,
  emails: [] as string[],
}));

vi.mock("@upstash/redis", () => {
  const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
  class Redis {
    async set(key: string, value: unknown, opts?: { nx?: boolean }) {
      if (h.redisDown) throw new Error("redis-down");
      if (opts?.nx && h.store.has(key)) return null;
      h.store.set(key, json(value));
      return "OK";
    }
    async get(key: string) {
      if (h.redisDown) throw new Error("redis-down");
      return h.store.get(key) ?? null;
    }
    async eval(_script: string, keys: string[]) {
      h.store.delete(keys[0]);
      return 1;
    }
    async lpush(key: string, value: unknown) {
      if (h.redisDown) throw new Error("redis-down");
      h.store.set(key, [json(value), ...((h.store.get(key) as unknown[]) ?? [])]);
    }
    async ltrim(key: string, from: number, to: number) {
      h.store.set(key, ((h.store.get(key) as unknown[]) ?? []).slice(from, to + 1));
    }
    async expire() {}
    async lrange(key: string, from: number, to: number) {
      if (h.redisDown) throw new Error("redis-down");
      return ((h.store.get(key) as unknown[]) ?? []).slice(from, to + 1);
    }
    pipeline() {
      const calls: (() => Promise<unknown>)[] = [];
      const p = new Proxy({}, {
        get: (_t, name: string) =>
          name === "exec"
            ? async () => { const out = []; for (const call of calls) out.push(await call()); return out; }
            : (...args: unknown[]) => { calls.push(() => (this as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name](...args)); return p; },
      });
      return p;
    }
  }
  return { Redis };
});

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async () => (h.photosDown ? { data: null, error: { code: "57014" } } : { data: Array.from({ length: h.photos }, () => ({ storage_path: "private/path.webp" })), error: null }),
    from(table: string) {
      if (table !== "ops_alerts") throw new Error("unexpected table " + table);
      const keep: ((r: Row) => boolean)[] = [];
      let patch: Partial<Row> | null = null;
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        gte: (c: keyof Row, v: string) => (keep.push((r) => String(r[c]) >= v), q),
        eq: (c: keyof Row, v: unknown) => (keep.push((r) => r[c] === v), q),
        in: (c: keyof Row, v: unknown[]) => (keep.push((r) => v.includes(r[c])), q),
        is: (c: keyof Row, v: unknown) => (keep.push((r) => r[c] === v), q),
        update: (v: Partial<Row>) => ((patch = v), q),
        insert: (v: Partial<Row>) => {
          if (h.alertsDown) return Promise.resolve({ error: { code: "57014" } });
          h.rows.push({ id: String(h.rows.length + 1), created_at: new Date().toISOString(), resolved_at: null, resolution_note: null, ...v } as Row);
          return Promise.resolve({ error: null });
        },
        then(resolve: (v: unknown) => void) {
          if (h.alertsDown) return resolve({ data: null, error: { code: "57014" } });
          const hit = h.rows.filter((r) => keep.every((k) => k(r)));
          if (patch) hit.forEach((r) => Object.assign(r, patch));
          resolve({ data: hit.map((r) => ({ ...r })), error: null });
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: async (a: { event: string }) => { h.emails.push(a.event); } }));

import { loadJobHealthReport, checkJobHealth } from "@/lib/ops/job-health/report";
import { withJobRun } from "@/lib/ops/job-health/track";
import { ALL_JOBS, DAILY_JOBS, type DailyJobKey } from "@/lib/ops/job-health/jobs";
import { planJobAlerts, type JobStates } from "@/lib/ops/job-health/alerts";
import { recordReminderSchedulerHealthAlert } from "@/lib/cron/reminder-heartbeat";

const HOUR = 3_600_000;
const START = Date.parse("2026-12-01T05:00:00.000Z");
const PHOTO: DailyJobKey = "drain-profile-photo-deletions";
const answer = (body: unknown, status = 200) => async () => Response.json(body, { status });
const goodAnswer = (key: DailyJobKey): unknown =>
  key === "waitlist-decline-owner-email" ? { ok: true, sent: 0, failed: 0, remaining: 0, retention: { ok: true, remaining: 0, partialFailure: false } } : { ok: true };
const reminderBeat = () => h.store.set("reminder_cron:last_success", { at: new Date().toISOString() });

async function day(n: number, opts: { skip?: DailyJobKey[]; photos?: number; photoAnswer?: () => Promise<Response> } = {}) {
  vi.setSystemTime(START + n * 24 * HOUR);
  h.photos = opts.photos ?? 0;
  reminderBeat();
  for (const job of DAILY_JOBS) {
    if (opts.skip?.includes(job.key)) continue;
    await withJobRun(job.key, job.key === PHOTO && opts.photoAnswer ? opts.photoAnswer : answer(goodAnswer(job.key)));
  }
}
async function startAndHang(key: DailyJobKey) {
  void withJobRun(key, () => new Promise<Response>(() => undefined));
  await new Promise((resolve) => setImmediate(resolve));
}
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const personCloses = () => open().forEach((r) => Object.assign(r, { resolved_at: new Date().toISOString(), resolution_note: "Seen" }));
const open = () => h.rows.filter((r) => r.resolved_at === null);
const state = async (key: string) => (await loadJobHealthReport()).jobs.find((j) => j.key === key)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  h.store.clear();
  Object.assign(h, { redisDown: false, rows: [], alertsDown: false, photos: 0, photosDown: false, emails: [] });
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://fake.upstash.io");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "fake");
  vi.stubEnv("HONE_JOB_HEALTH_ALERTS_ENABLED", "true");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("alerts over several days", () => {
  it("says nothing while every job runs and every queue is empty", async () => {
    for (let n = 0; n < 6; n++) await day(n);
    expect(h.rows).toEqual([]);
    expect((await loadJobHealthReport()).jobs.map((j) => j.state)).not.toContain("not_running");
  });

  it("a missed job: one alert and one email however often it is checked, closed when it runs again", async () => {
    await day(0);
    await day(1, { skip: [PHOTO] });
    expect(open()).toEqual([]);
    for (let n = 2; n < 5; n++) await day(n, { skip: [PHOTO] });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ event: "job_health_not_running", severity: "critical", studio_id: null, client_id: null, safe_details: { job: PHOTO, problem: "not_running" } });
    expect(h.rows[0].message).toBe("Profile photo deletion: It has not run for 2 days. It should run once a day. Check this job under Cron Jobs in Vercel.");
    expect(h.emails).toEqual(["job_health_not_running"]);
    await day(5);
    expect(h.rows).toHaveLength(1);
    expect(open()).toEqual([]);
    expect(h.rows[0].resolution_note).toBe("Closed automatically. Profile photo deletion is working again.");
  });

  it("a job that runs while work grows: a different alert, no email, closed when it catches up", async () => {
    await day(0);
    await day(1, { photos: 3 });
    expect(h.rows).toEqual([]);
    for (const [n, photos] of [[2, 5], [3, 9], [4, 7]]) await day(n, { photos });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ event: "job_health_behind", severity: "warning", safe_details: { job: PHOTO, left_before: 3, left_now: 5 } });
    expect(JSON.stringify(h.rows)).not.toContain("private/path");
    expect(h.emails).toEqual([]);
    expect((await state(PHOTO)).history).toEqual([0, 3, 5, 9, 7]);
    await day(5, { photos: 0 });
    expect(open()).toEqual([]);
  });

  it("a second outage after a recovery gets its own alert", async () => {
    const down = { skip: [PHOTO] };
    await day(0);
    await day(1, down); await day(2, down);
    await day(3);
    await day(4, down); await day(5, down);
    expect(h.rows.map((r) => r.resolved_at === null)).toEqual([false, true]);
  });

  it("when the problem changes, the old alert closes and only the new one stays open", async () => {
    await day(0);
    await day(1, { photoAnswer: answer({ ok: false }, 500) });
    expect(open().map((r) => r.event)).toEqual(["job_health_failing"]);
    await day(2, { skip: [PHOTO] }); await day(3, { skip: [PHOTO] });
    expect(open().map((r) => r.event)).toEqual(["job_health_not_running"]);
    expect(h.rows[0].resolution_note).toContain("different problem");
  });

  it("an alert a person closed is not raised again for the same problem", async () => {
    await day(0);
    await day(1, { skip: [PHOTO] }); await day(2, { skip: [PHOTO] });
    h.rows[0].resolved_at = new Date().toISOString();
    await day(3, { skip: [PHOTO] });
    expect(h.rows).toHaveLength(1);
  });

  it("does not repeat a failure the job already reported itself", async () => {
    await day(0);
    vi.setSystemTime(START + 24 * HOUR);
    reminderBeat();
    const failed = async () => {
      h.rows.push({ id: "own", event: "cron_route_failed", severity: "critical", message: "", route: "/api/cron/materialize-recurring-breaks", created_at: new Date().toISOString(), resolved_at: null, resolution_note: null, safe_details: {}, studio_id: null, client_id: null });
      return Response.json({ ok: false }, { status: 500 });
    };
    await withJobRun("materialize-recurring-breaks", failed);
    expect((await state("materialize-recurring-breaks")).state).toBe("failing");
    expect(h.rows.map((r) => r.id)).toEqual(["own"]);
  });

  it("closes the reminder schedule alert when reminders run again, and leaves single failed runs for a person", async () => {
    await day(0);
    const row = (id: string, event: string) => ({ id, event, severity: "critical", message: "", route: "/api/cron/appointment-reminders", created_at: new Date().toISOString(), resolved_at: null, resolution_note: null, safe_details: {}, studio_id: null, client_id: null });
    h.rows.push(row("quiet", "reminder_scheduler_stale"), row("one-run", "cron_route_failed"));
    vi.setSystemTime(START + 2 * HOUR);
    await checkJobHealth();
    expect(open()).toHaveLength(2);
    reminderBeat();
    await checkJobHealth();
    expect(open().map((r) => r.id)).toEqual(["one-run"]);
  });
});

describe("a job that starts and never finishes", () => {
  it("is running now for 15 minutes, which neither closes its alert nor counts as working", async () => {
    await day(0);
    for (let n = 1; n < 4; n++) {
      await day(n, { skip: [PHOTO] });
      await startAndHang(PHOTO);
      later(5 * 60_000);
      reminderBeat();
      await checkJobHealth();
      expect((await state(PHOTO)).state).toBe("running");
      if (n > 1) expect(open()).toHaveLength(1);
      later(3 * HOUR);
      reminderBeat();
      await checkJobHealth();
      expect(await state(PHOTO)).toMatchObject({ state: "failing", what: "The last run started but did not finish." });
    }
    expect(h.rows).toHaveLength(1);
    await day(4);
    expect(open()).toEqual([]);
  });

  it("is noticed even when its last finished run was switched off", async () => {
    await day(0, { photoAnswer: answer({ ok: true, skipped: true }) });
    expect((await state(PHOTO)).state).toBe("off");
    await day(1, { skip: [PHOTO] });
    await startAndHang(PHOTO);
    later(HOUR);
    reminderBeat();
    await checkJobHealth();
    expect((await state(PHOTO)).state).toBe("failing");
    expect(open().map((r) => r.event)).toEqual(["job_health_failing"]);
  });
});

it("a switched off job that stops being called at all did not run", async () => {
  await day(0, { photoAnswer: answer({ ok: true, skipped: true }) });
  await day(1, { skip: [PHOTO] });
  await day(2, { skip: [PHOTO] });
  expect((await state(PHOTO)).state).toBe("not_running");
  expect(open().map((r) => r.event)).toEqual(["job_health_not_running"]);
});

it("switching a failing job off closes its alert without saying it works", async () => {
  await day(0);
  await day(1, { photoAnswer: answer({ ok: false }, 500) });
  expect(open()).toHaveLength(1);
  await day(2, { photoAnswer: answer({ ok: true, skipped: true }) });
  expect(open()).toEqual([]);
  expect(h.rows[0].resolution_note).toBe("Closed automatically. Profile photo deletion is switched off.");
});

it("a daily job added later waits for its first run, then counts as missed", async () => {
  for (let n = 0; n < 3; n++) await day(n, { skip: [PHOTO] });
  for (const key of [...h.store.keys()]) if (key.includes(PHOTO)) h.store.delete(key);
  h.rows = [];
  await day(3, { skip: [PHOTO] });
  expect((await state(PHOTO)).state).toBe("no_record");
  expect(h.rows).toEqual([]);
  await day(4, { skip: [PHOTO] });
  await day(5, { skip: [PHOTO] });
  expect((await state(PHOTO)).state).toBe("not_running");
  expect(h.rows).toHaveLength(1);
});

describe("an alert a person closed stays closed for as long as the same problem lasts", () => {
  it("a job that hangs every day", async () => {
    await day(0);
    for (let n = 1; n < 6; n++) {
      await day(n, { skip: [PHOTO] });
      await startAndHang(PHOTO);
      later(HOUR);
      reminderBeat();
      await checkJobHealth();
      personCloses();
    }
    expect(h.rows).toHaveLength(1);
  });
  it.each([
    ["fails after it has worked", 1],
    ["has never worked", 0],
  ])("a job that %s, for longer than the 14 runs kept", async (_name, from) => {
    if (from === 1) await day(0);
    for (let n = from; n < 32; n++) {
      await day(n, { photoAnswer: answer({ ok: false }, 500) });
      personCloses();
    }
    expect(h.rows.map((r) => r.event)).toEqual(["job_health_failing"]);
    await day(32);
    await day(33, { photoAnswer: answer({ ok: false }, 500) });
    expect(open()).toHaveLength(1);
  });
  it("a queue that keeps growing for longer than the 14 runs kept", async () => {
    await day(0);
    for (let n = 1; n < 32; n++) {
      await day(n, { photos: n });
      personCloses();
    }
    expect(h.rows.map((r) => r.event)).toEqual(["job_health_behind"]);
    await day(32);
    await day(33, { photos: 3 });
    await day(34, { photos: 6 });
    expect(open()).toHaveLength(1);
  });
});

describe("one reminder outage", () => {
  const heartbeatExpires = () => h.store.delete("reminder_cron:last_success");
  const schedulerCheck = async () => { await recordReminderSchedulerHealthAlert(); await checkJobHealth(); };
  it("is one alert and one email from the first check to the last, and closes when reminders run", async () => {
    await day(0);
    later(2 * HOUR);
    await checkJobHealth();
    await schedulerCheck();
    later(23 * HOUR);
    heartbeatExpires();
    await schedulerCheck();
    expect(h.rows.map((r) => r.event)).toEqual(["reminder_scheduler_stale"]);
    expect(h.emails).toEqual(["reminder_scheduler_stale"]);
    reminderBeat();
    await checkJobHealth();
    expect(open()).toEqual([]);
  });
  it("that gets worse keeps only the worse alert open", async () => {
    await day(0);
    later(40 * 60_000);
    await schedulerCheck();
    expect(open().map((r) => r.event)).toEqual(["reminder_scheduler_degraded"]);
    later(HOUR);
    await schedulerCheck();
    expect(open().map((r) => r.event)).toEqual(["reminder_scheduler_stale"]);
    expect(h.emails).toEqual(["reminder_scheduler_stale"]);
  });
  it("found with two alerts already open is left with one", async () => {
    await day(0);
    vi.stubEnv("HONE_JOB_HEALTH_ALERTS_ENABLED", "");
    later(2 * HOUR);
    await recordReminderSchedulerHealthAlert();
    heartbeatExpires();
    await recordReminderSchedulerHealthAlert();
    expect(open()).toHaveLength(2);
    vi.stubEnv("HONE_JOB_HEALTH_ALERTS_ENABLED", "true");
    await checkJobHealth();
    expect(open().map((r) => r.event)).toEqual(["reminder_scheduler_missing"]);
  });
});

describe("what is not known", () => {
  it("a count that fails on every run is never shown as working, and leaves the backlog alert open", async () => {
    await day(0);
    await day(1, { photos: 3 });
    await day(2, { photos: 9 });
    expect(open().map((r) => r.event)).toEqual(["job_health_behind"]);
    h.photosDown = true;
    for (let n = 3; n < 20; n++) await day(n);
    expect(await state(PHOTO)).toMatchObject({ state: "uncounted", left: null, alertOpen: true });
    expect(open()).toHaveLength(1);
    h.photosDown = false;
    await day(20);
    expect(await state(PHOTO)).toMatchObject({ state: "ok", left: 0 });
    expect(open()).toEqual([]);
  });
  it("an unreadable job, or one with no record yet, changes no alert even when one is open", () => {
    const row = { id: "1", event: "job_health_not_running", route: null, created_at: new Date().toISOString(), resolved_at: null, resolution_note: null, safe_details: { job: PHOTO } };
    for (const kind of ["unreadable", "no_record", "running"] as const) {
      const states = Object.fromEntries(ALL_JOBS.map((job) => [job.key, { kind }])) as JobStates;
      expect(planJobAlerts(states, [row])).toEqual({ raise: [], close: [] });
    }
  });
  it("raises nothing when it cannot see which alerts are already open", async () => {
    await day(0);
    await day(1, { skip: [PHOTO] });
    h.alertsDown = true;
    await day(2, { skip: [PHOTO] });
    expect(h.rows).toEqual([]);
    h.alertsDown = false;
    await checkJobHealth();
    expect(h.rows).toHaveLength(1);
  });
  it("raises and closes nothing while the records cannot be read, and shows every job as not known", async () => {
    await day(0);
    await day(1, { skip: [PHOTO] }); await day(2, { skip: [PHOTO] });
    h.redisDown = true;
    await checkJobHealth();
    expect(open()).toHaveLength(1);
    const report = await loadJobHealthReport();
    expect(report.records).toBe("unreadable");
    expect(new Set(report.jobs.map((j) => j.state))).toEqual(new Set(["unreadable"]));
  });
  it("keeps a failed count as unknown, not as zero", async () => {
    await day(0);
    h.photosDown = true;
    await day(1);
    expect((await state(PHOTO)).left).toBeNull();
  });
  it("cannot tell quiet reminders from failing ones without the alert list, and says so", async () => {
    await day(0);
    vi.setSystemTime(START + 2 * HOUR);
    expect((await state("appointment-reminders")).state).toBe("not_running");
    h.alertsDown = true;
    expect((await state("appointment-reminders")).state).toBe("unreadable");
  });
});

describe("switched off, as shipped", () => {
  it.each([undefined, "", "1", "TRUE"])("%s raises nothing, but still records runs for the page", async (value) => {
    vi.stubEnv("HONE_JOB_HEALTH_ALERTS_ENABLED", value);
    await day(0);
    await day(1, { skip: [PHOTO] }); await day(2, { skip: [PHOTO] });
    expect(h.rows).toEqual([]);
    expect(await state(PHOTO)).toMatchObject({ state: "not_running", alertOpen: false });
  });
});

describe("the job itself is never affected", () => {
  it("returns the job's own answer untouched when the store is down", async () => {
    h.redisDown = true;
    const res = await withJobRun("lead-alerts", answer({ ok: false, failed: 2 }, 500));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, failed: 2 });
  });
  it("lets the job's own error through and records the failed run", async () => {
    await expect(withJobRun(PHOTO, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await state(PHOTO)).toMatchObject({ state: "failing", what: "The last run failed." });
  });
  it("keeps 14 runs and no more", async () => {
    for (let n = 0; n < 17; n++) await day(n);
    expect(h.store.get(`job_run:${PHOTO}:runs`)).toHaveLength(14);
  });
  it("stores only times, an outcome and a count", async () => {
    await day(0, { photos: 2 });
    expect(Object.keys((h.store.get(`job_run:${PHOTO}:runs`) as object[])[0]).sort()).toEqual(["finishedAt", "left", "outcome", "startedAt"]);
  });
});
