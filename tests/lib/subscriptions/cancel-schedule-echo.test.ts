import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// An owner's in-app cancel is applied at Stripe, which then echoes the same schedule as customer.subscription.updated,
// timed in whole seconds. record_hone_cancel_schedule (0430) refuses an event older than the stored state, so the
// in-app stamp must never be later than Stripe's own event. The echo is not a mismatch and must not log
// billing_cancel_schedule_unmatched. An older event that DISAGREES with what Hone holds is still refused and logged.
// Both writers run for real here: processSubscriptionChange and the billing webhook route.

const ATTEMPT = "11111111-1111-4111-8111-111111111111";
const CHANGE = "44444444-4444-4444-8444-444444444444";
const USER = "22222222-2222-4222-8222-222222222222";
const OTHER_USER = "33333333-3333-4333-8333-333333333333";
const CANCEL_AT = 1767225600;

type Row = {
  id: string; user_id: string; subscription_id: string; customer_id: string; state: string; change_target: string | null;
  cancel_at: string | null; cancel_state_at: string | null; canceled_at: string | null;
};

const S = vi.hoisted(() => ({
  row: null as unknown as Row,
  event: { created: 0 },
  sub: { cancelAt: null as number | null, user: "" },
  stripe: { appliedAtMs: 0, answeredAtMs: 0 },
  tableReads: [] as string[],
}));

// The 0430 rules for hone_set_cancel_schedule, against one attempt row.
function setCancelSchedule(cancelAt: string | null, eventAt: string): boolean {
  const a = S.row;
  if (a.state !== "paid" || a.canceled_at !== null) return false;
  if (a.cancel_state_at !== null && Date.parse(eventAt) < Date.parse(a.cancel_state_at)) return false;
  a.cancel_at = cancelAt;
  a.cancel_state_at = eventAt;
  return true;
}

const RPCS: Record<string, (c: Record<string, string | boolean | null>) => unknown> = {
  claim_hone_subscription_change: () => S.row.change_target === null ? null : {
    id: CHANGE, plan: "solo", target: S.row.change_target, user: USER, attempt: ATTEMPT, subscription: "sub_1", customer: "cus_1",
  },
  finish_hone_cancel_change: (c) => {
    if (S.row.change_target === null) return false;
    setCancelSchedule(c.p_cancel_at as string | null, c.p_event_at as string);
    S.row.change_target = null;
    return true;
  },
  record_hone_cancel_schedule: (c) => {
    const a = S.row;
    if (a.id !== c.p_attempt || a.user_id !== c.p_user || a.subscription_id !== c.p_subscription
        || a.customer_id !== c.p_customer) return false;
    return setCancelSchedule(c.p_cancel_at as string | null, c.p_event_at as string);
  },
};

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, string | boolean | null>) => {
      if (!RPCS[fn]) throw new Error(`unexpected rpc ${fn}`);
      return { data: RPCS[fn](args), error: null };
    },
    // 0387 revokes every privilege on the billing tables from service_role: a read answers 42501, never a row.
    from: (table: string) => {
      S.tableReads.push(table);
      const q = {
        select: () => q, eq: () => q,
        maybeSingle: async () => ({ data: null, error: { code: "42501", message: `permission denied for table ${table}` } }),
      };
      return q;
    },
  }),
}));

vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({
    applyCancelSchedule: async (change: { target: "cancel" | "resume" }) => {
      S.sub.cancelAt = change.target === "cancel" ? CANCEL_AT : null;
      S.event.created = Math.floor(S.stripe.appliedAtMs / 1000);
      vi.setSystemTime(S.stripe.answeredAtMs);
      return { outcome: change.target === "cancel" ? "scheduled" : "resumed", cancelAt: S.sub.cancelAt };
    },
    constructEvent: () => ({
      id: "evt_echo", type: "customer.subscription.updated", livemode: false, created: S.event.created,
      object: { id: "sub_1" },
    }),
    retrieveSubscription: async () => ({
      id: "sub_1", livemode: false, status: "active", customer: "cus_1",
      metadata: { hone_attempt_id: ATTEMPT, hone_user_id: S.sub.user },
      cancel_at: S.sub.cancelAt, cancel_at_period_end: false, items: [{ current_period_end: CANCEL_AT }],
      automatic_tax: { enabled: true, disabled_reason: null },
    }),
  }),
}));

const iso = (ms: number) => new Date(ms).toISOString();

// Hone asks at `asked`, Stripe applies the change at `applied` and the answer is back at `answered` (milliseconds).
async function inAppChange(target: "cancel" | "resume", asked: number, applied: number, answered: number) {
  S.row.change_target = target;
  S.stripe = { appliedAtMs: applied, answeredAtMs: answered };
  vi.setSystemTime(asked);
  const { processSubscriptionChange } = await import("@/lib/subscriptions/subscription-change");
  expect(await processSubscriptionChange(CHANGE)).toBe(target === "cancel" ? "scheduled" : "resumed");
  expect(S.row.cancel_at).toBe(target === "cancel" ? iso(CANCEL_AT * 1000) : null);
}

let errors: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  S.sub = { cancelAt: null, user: USER };
  S.row = {
    id: ATTEMPT, user_id: USER, subscription_id: "sub_1", customer_id: "cus_1", state: "paid", change_target: null,
    cancel_at: null, cancel_state_at: null, canceled_at: null,
  };
  S.tableReads = [];
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void errors.push(String(line)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function deliver(createdSeconds = S.event.created) {
  S.event.created = createdSeconds;
  const { POST } = await import("@/app/api/billing/webhook/route");
  const res = await POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", headers: { "stripe-signature": "t=1,v1=fixture" }, body: "{}",
  }));
  return res.status;
}

const unmatchedLogged = () => errors.some((l) => l.includes("billing_cancel_schedule_unmatched"));

describe("Stripe's echo of an owner's own change is not a mismatch", () => {
  it.each([
    ["asked, applied and answered inside one second", 1765000000_100, 1765000000_250, 1765000000_400],
    ["Stripe applied at .9 s and answered in the next second", 1765000000_700, 1765000000_900, 1765000001_050],
    ["Stripe took several seconds to answer", 1765000000_100, 1765000002_000, 1765000006_000],
  ])("cancel, %s: 200 and no unmatched error", async (_, asked, applied, answered) => {
    await inAppChange("cancel", asked, applied, answered);
    expect(await deliver()).toBe(200);
    expect(unmatchedLogged()).toBe(false);
    expect(S.row.cancel_at).toBe(iso(CANCEL_AT * 1000));
  });

  it("undoing the cancel in the same second: the echo keeps the subscription running and logs nothing", async () => {
    await inAppChange("cancel", 1765000000_100, 1765000000_200, 1765000000_300);
    await inAppChange("resume", 1765000000_400, 1765000000_500, 1765000000_600);
    expect(await deliver()).toBe(200);
    expect(unmatchedLogged()).toBe(false);
    expect(S.row.cancel_at).toBeNull();
  });

  it("the webhook never reads the attempt table, which service_role may not select", async () => {
    await inAppChange("cancel", 1765000000_100, 1765000000_250, 1765000000_400);
    await deliver();
    await deliver(1764999000);
    expect(S.tableReads).toEqual([]);
  });
});

describe("the stale-event protection is unchanged", () => {
  it("an older event that disagrees with what Hone holds is refused, leaves the row alone, and is logged", async () => {
    await inAppChange("cancel", 1765000000_100, 1765000000_250, 1765000000_400);
    const held = { ...S.row };
    S.sub.cancelAt = null;
    expect(await deliver(1764999000)).toBe(200);
    expect(S.row).toEqual(held);
    expect(unmatchedLogged()).toBe(true);
  });

  it("a matching schedule on an attempt that has already ended is still logged", async () => {
    await inAppChange("cancel", 1765000000_100, 1765000000_250, 1765000000_400);
    S.row.canceled_at = iso(1765000000_500);
    await deliver();
    expect(unmatchedLogged()).toBe(true);
  });

  it("a matching schedule for another user's attempt is still logged", async () => {
    await inAppChange("cancel", 1765000000_100, 1765000000_250, 1765000000_400);
    S.sub.user = OTHER_USER;
    await deliver();
    expect(unmatchedLogged()).toBe(true);
  });

  it("CONTROL: a newer event is recorded and logs nothing", async () => {
    S.sub.cancelAt = CANCEL_AT;
    await deliver(1765000005);
    expect(S.row.cancel_at).toBe(iso(CANCEL_AT * 1000));
    expect(unmatchedLogged()).toBe(false);
  });
});
