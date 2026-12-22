import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/materialize-recurring-breaks/route";

const h = vi.hoisted(() => ({ rpc: vi.fn(), alert: vi.fn(), rules: [] as unknown[] }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: async () => ({ data: h.rules, error: null }) }) }),
    rpc: h.rpc,
  }),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: h.alert }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderSchedulerHealthAlert: vi.fn() }));
vi.mock("@/lib/waitlist/retention-run", () => ({ checkRetentionHealthForCron: vi.fn() }));

const run = async () => {
  const res = await GET(
    new Request("https://hone.example/api/cron/materialize-recurring-breaks", { headers: { authorization: "Bearer synthetic" } }),
  );
  return (await res.json()) as { ok: boolean; succeeded: number; failures: { studio_id: string }[] };
};
const rulesTried = () => h.rpc.mock.calls.map(([, args]) => (args as { p_rule_id: string }).p_rule_id);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", "synthetic");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  h.rules = [
    { id: "a1", studio_id: "studio-a", studio: { timezone: "America/Toronto" } },
    { id: "a2", studio_id: "studio-a", studio: { timezone: "America/Toronto" } },
    { id: "b1", studio_id: "studio-b", studio: { timezone: "America/Vancouver" } },
  ];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("recurring breaks: one studio's failure and the next run", () => {
  it("a rule that fails in one studio does not stop the other studio's rules, and raises one alert", async () => {
    h.rpc.mockImplementation(async (_fn: string, args: { p_rule_id: string }) => ({
      error: args.p_rule_id === "a1" ? { code: "23P01", message: "conflict" } : null,
    }));
    const body = await run();
    expect(rulesTried()).toEqual(["a1", "a2", "b1"]);
    expect(body).toMatchObject({ ok: false, succeeded: 2, failures: [{ studio_id: "studio-a" }] });
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("the next run tries every rule again, including the one that failed", async () => {
    h.rpc.mockResolvedValueOnce({ error: { code: "57014", message: "timeout" } }).mockResolvedValue({ error: null });
    expect((await run()).succeeded).toBe(2);
    h.rpc.mockClear();
    expect(await run()).toMatchObject({ ok: true, succeeded: 3, failures: [] });
    expect(rulesTried()).toEqual(["a1", "a2", "b1"]);
  });
});
