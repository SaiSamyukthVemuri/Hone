import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// An owner's in-app cancel stores the schedule with a millisecond time taken after Stripe answered. Stripe then echoes
// the same schedule as customer.subscription.updated, timed in whole seconds, so the echo always reads as older and
// record_hone_cancel_schedule (0430) refuses it. That echo is not a mismatch and must not log
// billing_cancel_schedule_unmatched. An older event that DISAGREES with what Hone holds is still refused and logged.

const ATTEMPT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const OTHER_USER = "33333333-3333-4333-8333-333333333333";
const CANCEL_AT = 1767225600;

type Row = {
  id: string; user_id: string; subscription_id: string; customer_id: string; state: string;
  cancel_at: string | null; cancel_state_at: string | null; canceled_at: string | null;
};

const S = vi.hoisted(() => ({
  row: null as unknown as Row,
  event: { created: 0 },
  sub: { cancelAt: null as number | null, user: "" },
}));

// The 0430 rules for record_hone_cancel_schedule / hone_set_cancel_schedule, against one attempt row.
function recordCancelSchedule(c: {
  p_subscription: string; p_customer: string; p_attempt: string; p_user: string; p_cancel_at: string | null; p_event_at: string;
}): boolean {
  const a = S.row;
  if (a.id !== c.p_attempt || a.user_id !== c.p_user || a.subscription_id !== c.p_subscription
      || a.customer_id !== c.p_customer || a.state !== "paid") return false;
  if (a.canceled_at !== null) return false;
  if (a.cancel_state_at !== null && Date.parse(c.p_event_at) < Date.parse(a.cancel_state_at)) return false;
  a.cancel_at = c.p_cancel_at === null ? null : pg(Date.parse(c.p_cancel_at));
  a.cancel_state_at = c.p_event_at;
  return true;
}

function attemptsQuery() {
  const filters: Array<[string, unknown]> = [];
  const q = {
    select: () => q,
    eq: (col: string, val: unknown) => (filters.push([col, val]), q),
    maybeSingle: async () => {
      const r = S.row as unknown as Record<string, unknown>;
      const hit = filters.every(([col, val]) => r[col] === val);
      return { data: hit ? { cancel_at: S.row.cancel_at, canceled_at: S.row.canceled_at } : null, error: null };
    },
  };
  return q;
}

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Parameters<typeof recordCancelSchedule>[0]) => {
      if (fn !== "record_hone_cancel_schedule") throw new Error(`unexpected rpc ${fn}`);
      return { data: recordCancelSchedule(args), error: null };
    },
    from: (table: string) => {
      if (table !== "hone_signup_attempts") throw new Error(`unexpected table ${table}`);
      return attemptsQuery();
    },
  }),
}));

vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({
    constructEvent: () => ({
      id: "evt_echo", type: "customer.subscription.updated", livemode: false, created: S.event.created,
      object: { id: "sub_1" },
    }),
    retrieveSubscription: async () => ({
      id: "sub_1", livemode: false, status: "active", customer: "cus_1",
      metadata: { hone_attempt_id: ATTEMPT, hone_user_id: S.sub.user },
      cancel_at: S.sub.cancelAt, cancel_at_period_end: false, items: [{ current_period_end: CANCEL_AT }],
    }),
  }),
}));

const iso = (ms: number) => new Date(ms).toISOString();
// PostgREST returns timestamptz as "2025-12-06T05:46:40+00:00", never "...000Z".
const pg = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "+00:00").replace(/Z$/, "+00:00");

// What processSubscriptionChange leaves behind after Stripe applied the owner's cancel: Stripe's schedule, stamped
// with the server's clock (milliseconds) once Stripe answered.
function afterInAppChange(cancelAt: number | null, stampedAtMs: number, extra: Partial<Row> = {}) {
  S.row = {
    id: ATTEMPT, user_id: USER, subscription_id: "sub_1", customer_id: "cus_1", state: "paid",
    cancel_at: cancelAt === null ? null : pg(cancelAt * 1000), cancel_state_at: iso(stampedAtMs), canceled_at: null,
    ...extra,
  };
}

let errors: string[];
beforeEach(() => {
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  S.sub = { cancelAt: CANCEL_AT, user: USER };
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void errors.push(String(line)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function deliverEcho(createdSeconds: number) {
  S.event.created = createdSeconds;
  const { POST } = await import("@/app/api/billing/webhook/route");
  const res = await POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", headers: { "stripe-signature": "t=1,v1=fixture" }, body: "{}",
  }));
  return res.status;
}

const unmatchedLogged = () => errors.some((l) => l.includes("billing_cancel_schedule_unmatched"));

describe("Stripe's echo of an owner's own cancel is not a mismatch", () => {
  it("echo in the same second as the in-app stamp: no unmatched error", async () => {
    afterInAppChange(CANCEL_AT, 1765000000_400);
    expect(await deliverEcho(1765000000)).toBe(200);
    expect(unmatchedLogged()).toBe(false);
  });

  it("Hone holds cancel_at in PostgREST's +00:00 form while the echo carries a Z instant: still no unmatched error", async () => {
    afterInAppChange(CANCEL_AT, 1765000000_400);
    expect(S.row.cancel_at).toMatch(/\+00:00$/);
    expect(await deliverEcho(1765000000)).toBe(200);
    expect(unmatchedLogged()).toBe(false);
  });

  it("echo across a second boundary (Stripe at .9 s, Hone stamped at the next second): no unmatched error", async () => {
    afterInAppChange(CANCEL_AT, 1765000001_050);
    expect(await deliverEcho(1765000000)).toBe(200);
    expect(unmatchedLogged()).toBe(false);
  });

  it("echo of an in-app resume (no schedule on either side): no unmatched error", async () => {
    S.sub.cancelAt = null;
    afterInAppChange(null, 1765000000_400);
    expect(await deliverEcho(1765000000)).toBe(200);
    expect(unmatchedLogged()).toBe(false);
  });
});

describe("the stale-event protection is unchanged", () => {
  it("an older event that disagrees with what Hone holds is refused, leaves the row alone, and is logged", async () => {
    S.sub.cancelAt = null;
    afterInAppChange(CANCEL_AT, 1765000000_400);
    expect(await deliverEcho(1764999000)).toBe(200);
    expect(S.row.cancel_at).toBe(pg(CANCEL_AT * 1000));
    expect(S.row.cancel_state_at).toBe(iso(1765000000_400));
    expect(unmatchedLogged()).toBe(true);
  });

  it("a matching schedule on an attempt that has already ended is still logged", async () => {
    afterInAppChange(CANCEL_AT, 1765000000_400, { canceled_at: iso(1765000000_500) });
    await deliverEcho(1765000000);
    expect(unmatchedLogged()).toBe(true);
  });

  it("a matching schedule for another user's attempt is still logged", async () => {
    S.sub.user = OTHER_USER;
    afterInAppChange(CANCEL_AT, 1765000000_400);
    await deliverEcho(1765000000);
    expect(unmatchedLogged()).toBe(true);
  });

  it("CONTROL: a newer event is recorded and logs nothing", async () => {
    afterInAppChange(null, 1765000000_400);
    await deliverEcho(1765000005);
    expect(S.row.cancel_at).toBe(pg(CANCEL_AT * 1000));
    expect(unmatchedLogged()).toBe(false);
  });
});
