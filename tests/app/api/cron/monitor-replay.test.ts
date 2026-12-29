import { afterEach, expect, it, vi } from "vitest";
import { replayPair } from "@/tests/helpers/replay";
import { recordReminderSchedulerHealthAlert } from "@/lib/cron/reminder-heartbeat";
import { raiseRetentionAlert } from "@/lib/waitlist/retention-health";

const { admin, notify } = vi.hoisted(() => ({ admin: vi.fn(), notify: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin }));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: notify }));
vi.mock("@/lib/logging/safe-log", () => ({ safeLog: { error: vi.fn() } }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const monitors = {
  reminders: async () => (await recordReminderSchedulerHealthAlert()).deduped,
  retention: async () => (await raiseRetentionAlert("missed", "synthetic", {}, "/api/cron/calendar-sync")) === "deduped",
};

it.each(["reminders", "retention"] as const)("%s monitor emails once per open incident, even under concurrent cron calls", async (monitor) => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  type Alert = { id: string; event: string; severity: string; resolved_at: string | null; created_at: string };
  const alerts = new Map<string, Alert>();
  admin.mockReturnValue({
    from(table: string) {
      if (table !== "ops_alerts") throw new Error(table);
      let lookup = "";
      let closed = false;
      let since = "";
      const rows = () => [...alerts.values()].reverse().filter((r) =>
        (Boolean(r.resolved_at) || r.created_at < since) === closed,
      );
      const query = {
        select() { return this; },
        eq(key: string, value: string) { if (key === "id") lookup = value; return this; },
        is() { return this; },
        gte(_key: string, value: string) { since = value; return this; },
        order() { return this; },
        or(filter: string) {
          closed = filter.includes("resolved_at.not.is.null");
          since = filter.split("created_at.lt.")[1] ?? "";
          return this;
        },
        limit() { return this; },
        then(resolve: (result: unknown) => void) { resolve({ data: rows(), error: null }); },
        async maybeSingle() { return { data: lookup ? alerts.get(lookup) : rows()[0] ?? null, error: null }; },
        async insert(row: Alert) {
          const id = row.id ?? crypto.randomUUID();
          if (alerts.has(id)) return { error: { code: "23505" } };
          alerts.set(id, { ...row, id, resolved_at: null, created_at: new Date().toISOString() });
          return { error: null };
        },
      };
      return query;
    },
  });
  const check = monitors[monitor];
  const pair = await replayPair(check);
  expect(alerts.size).toBe(1);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(pair.sort()).toEqual([false, true]);
  expect(await check()).toBe(true);
  for (const alert of alerts.values()) alert.resolved_at = new Date().toISOString();
  expect((await replayPair(check)).sort()).toEqual([false, true]);
  expect(alerts.size).toBe(2);
  expect(notify).toHaveBeenCalledTimes(2);

  vi.setSystemTime(Date.now() + 24 * 3_600_000);
  const nextDay = await replayPair(check);
  if (monitor === "retention") {
    expect(nextDay.sort()).toEqual([false, true]);
    expect(notify).toHaveBeenCalledTimes(3);
  } else {
    expect(nextDay).toEqual([true, true]);
    expect(notify).toHaveBeenCalledTimes(2);
  }
});
