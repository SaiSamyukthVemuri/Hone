import { afterEach, expect, it, vi } from "vitest";
import { replayPair } from "@/tests/helpers/replay";
import { GET } from "@/app/api/cron/stuck-fee-sweep/route";

const { admin, notify } = vi.hoisted(() => ({ admin: vi.fn(), notify: vi.fn() }));
vi.mock("@/lib/billing/platform-fee-settlement", () => ({
  checkPlatformFees: async () => ({ failed: 0 }), checkLostDisputes: async () => ({ failed: 0 }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin }));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: notify }));
vi.mock("@/lib/logging/safe-log", () => ({ safeLog: { error: vi.fn() } }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("simultaneous stuck fee sweeps persist and email once per attempt and reason", async () => {
  vi.stubEnv("CRON_SECRET", "synthetic-cron");
  const attempt = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    studio_id: "11111111-1111-4111-8111-111111111111",
    charge_reason: "no_show_fee",
    claimed_at: "2020-01-01T00:00:00Z",
    stripe_payment_intent_id: null as string | null,
  };
  const alerts = new Set<string>();
  const scans: number[] = [];
  admin.mockReturnValue({
    from(table: string) {
      if (table === "payment_charge_attempts") {
        return {
          select() { return this; }, in() { return this; }, eq() { return this; },
          or() { return this; }, order() { return this; },
          async range() { return { data: [attempt], error: null }; },
        };
      }
      if (table !== "ops_alerts") throw new Error(table);
      let lookup = "";
      return {
        select() { return this; },
        eq(key: string, value: string) { if (key === "id") lookup = value; return this; },
        async maybeSingle() { return { data: alerts.has(lookup) ? { id: lookup } : null, error: null }; },
        async limit() {
          scans.push(Date.now());
          return { data: [], error: null };
        },
        async insert(row: { id?: string }) {
          const id = row.id ?? crypto.randomUUID();
          if (alerts.has(id)) return { error: { code: "23505" } };
          alerts.add(id);
          return { error: null };
        },
      };
    },
  });
  const sweep = () => GET(new Request("https://example.invalid/api/cron/stuck-fee-sweep", {
    headers: { authorization: "Bearer synthetic-cron" },
  }));
  const pair = await replayPair(sweep);
  expect(scans).toEqual([expect.any(Number), scans[0]]);
  expect(alerts.size).toBe(1);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(pair.map((r) => r.status)).toEqual([200, 200]);
  const summaries = await Promise.all(pair.map((r) => r.json()));
  expect(summaries.map((s) => s.alerted).sort()).toEqual([0, 1]);
  expect(summaries.map((s) => s.already_alerted).sort()).toEqual([0, 1]);

  attempt.stripe_payment_intent_id = "pi_synthetic";
  await replayPair(sweep);
  attempt.id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await replayPair(sweep);
  expect(alerts.size).toBe(3);
  expect(notify).toHaveBeenCalledTimes(3);
});
