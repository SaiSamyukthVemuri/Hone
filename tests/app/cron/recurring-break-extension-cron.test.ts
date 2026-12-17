import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureConsole } from "../../lib/sms/helpers/log-capture";

// QA-P5-01: the nightly cron extends each rule with extend_recurring_break_rule, which decides every day
// on its own. A day the break could not keep in full is reported; a day skipped around a booking inside
// the break raises an ops alert, so the gap is never silent. Until 0524 is applied the route falls back
// to the strict materialize_recurring_break_rule.

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  calls: [] as string[],
  rpc: (() => ({ data: null, error: null })) as (name: string) => { data: unknown; error: unknown },
  alerts: [] as Array<Record<string, unknown>>,
}));
const rules = [
  { id: "r1", studio_id: "s1", studio: { timezone: "America/Toronto" } },
  { id: "r2", studio_id: "s2", studio: { timezone: "America/Edmonton" } },
];
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: rules, error: null }) }) }),
    rpc: (name: string) => {
      state.calls.push(name);
      return Promise.resolve(state.rpc(name));
    },
  }),
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (a: Record<string, unknown>) => {
    state.alerts.push(a);
  },
}));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderSchedulerHealthAlert: async () => {} }));
vi.mock("@/lib/waitlist/retention-run", () => ({ checkRetentionHealthForCron: async () => {} }));

let logs: ReturnType<typeof captureConsole>;
beforeEach(() => {
  logs = captureConsole();
  state.calls = [];
  state.alerts = [];
});

async function run() {
  const { GET } = await import("@/app/api/cron/materialize-recurring-breaks/route");
  const res = await GET(new Request("http://localhost/api/cron/materialize-recurring-breaks"));
  return res.json();
}

describe("recurring-break cron extension", () => {
  it("extends with extend_recurring_break_rule, counts clipped and covered days and alerts on reopened time", async () => {
    const answers: Record<string, unknown> = {
      r1: [
        { skipped_on: "2028-01-04", outcome: "clipped" },
        { skipped_on: "2028-01-05", outcome: "interior" },
      ],
      r2: [
        { skipped_on: "2028-01-06", outcome: "covered" },
        { skipped_on: "2028-01-07", outcome: "contended" },
      ],
    };
    let n = 0;
    state.rpc = () => ({ data: answers[["r1", "r2"][n++]], error: null });
    const body = await run();
    expect(state.calls).toEqual(["extend_recurring_break_rule", "extend_recurring_break_rule"]);
    expect(body).toMatchObject({
      ok: true,
      rules_processed: 2,
      succeeded: 2,
      clipped_occurrences: 1,
      covered_occurrences: 1,
      reopened_occurrences: 2,
      failures: [],
    });
    expect(logs.text()).toContain('"event":"recurring_break_time_reopened"');
    expect(state.alerts).toEqual([
      expect.objectContaining({
        event: "recurring_break_time_reopened",
        safeDetails: expect.objectContaining({
          reopened: [
            { rule_id: "r1", studio_id: "s1", date: "2028-01-05", outcome: "interior" },
            { rule_id: "r2", studio_id: "s2", date: "2028-01-07", outcome: "contended" },
          ],
        }),
      }),
    ]);
  });

  it("raises no alert when every day was kept, clipped or covered", async () => {
    state.rpc = () => ({ data: [{ skipped_on: "2028-01-04", outcome: "clipped" }], error: null });
    const body = await run();
    expect(body).toMatchObject({ ok: true, succeeded: 2, clipped_occurrences: 2, reopened_occurrences: 0 });
    expect(state.alerts).toEqual([]);
  });

  it("falls back to the strict command while 0524 is not applied", async () => {
    state.rpc = (name) =>
      name === "extend_recurring_break_rule"
        ? { data: null, error: { code: "PGRST202", message: "not found" } }
        : { data: null, error: null };
    const body = await run();
    expect(state.calls).toEqual([
      "extend_recurring_break_rule",
      "materialize_recurring_break_rule",
      "extend_recurring_break_rule",
      "materialize_recurring_break_rule",
    ]);
    expect(body).toMatchObject({ ok: true, succeeded: 2, failures: [] });
  });

  it("still reports a failed rule with a closed code", async () => {
    state.rpc = () => ({ data: null, error: { code: "23P01", message: "conflicting key value" } });
    const body = await run();
    expect(body.failures).toEqual([
      { rule_id: "r1", studio_id: "s1", error: "23P01", code: "23P01" },
      { rule_id: "r2", studio_id: "s2", error: "23P01", code: "23P01" },
    ]);
  });
});
