import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, subscription, untaxed } from "./helpers/fake-billing-client";

// Synthetic ids only. A buyer who pays but is put on hold (apply_hone_billing_invoice answers "held") has no studio until
// an operator acts, within three days. The alert must be a stored ops_alerts row, once per purchase.

const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const STUDIO = "33333333-3333-4333-8333-333333333333";
const EVENT = "paid_signup_held_for_operator";

type Row = Record<string, unknown> & { id: string; event: string };
const S = vi.hoisted(() => ({
  rows: [] as Row[],
  appliedEvents: new Set<string>(),
  attempt: "held" as "held" | "paid" | "expired",
  rpcs: [] as string[],
  held: { data: null, error: null } as { data: unknown; error: unknown },
  insertError: null as null | { code: string } | "throw",
  email: vi.fn(async () => undefined),
}));

vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: S.email }));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: { p_event: string }) => {
      S.rpcs.push(fn);
      // 0481 in order: an ended attempt is refused, a known event is a duplicate, then the attempt's own state answers.
      if (fn === "apply_hone_billing_invoice") {
        if (S.attempt === "expired") return { data: "refused", error: null };
        if (S.appliedEvents.has(args.p_event)) return { data: "duplicate", error: null };
        S.appliedEvents.add(args.p_event);
        return { data: S.attempt === "paid" ? "already_provisioned" : "held", error: null };
      }
      if (fn === "hone_held_purchase") return S.held;
      if (fn === "claim_hone_paid_signup_alert") return { data: null, error: null };
      if (fn === "record_hone_cancel_schedule") return { data: true, error: null };
      throw new Error(`unexpected rpc ${fn}`);
    },
    // 0387 revokes hone_signup_attempts from service_role, so the webhook can never read the hold from the table.
    from: (table: string) => {
      if (table !== "ops_alerts") throw new Error(`unexpected table ${table}`);
      return {
        insert: async (row: Row) => {
          if (S.insertError === "throw") throw new Error("fetch failed");
          if (S.insertError) return { error: S.insertError };
          const id = row.id ?? `generated-${S.rows.length}`;
          if (S.rows.some((r) => r.id === id)) return { error: { code: "23505" } };
          S.rows.push({ ...row, id });
          return { error: null };
        },
      };
    },
  }),
}));

vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({
    constructEvent: (raw: string): BillingEvent => ({
      id: raw, type: "invoice.paid", created: 1_800_000_000, livemode: false,
      object: { id: "in_held", mode: null, client_reference_id: null, subscription: "sub_held", metadata: {} },
    }),
    readInvoice: async () => ({
      id: "in_held", subscription: "sub_held", customer: "cus_held", reason: "subscription_create", status: "paid",
      currency: "usd", ...untaxed(), live: false, price: ENV_ON.HONE_STRIPE_PRICE_SOLO,
    }),
    retrieveSubscription: async () => subscription({
      id: "sub_held", customer: "cus_held", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" },
    }),
  }),
}));

const { POST } = await import("@/app/api/billing/webhook/route");

function deliver(eventId: string) {
  return POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: eventId,
  }));
}

let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  S.rows.length = 0;
  S.appliedEvents.clear();
  S.attempt = "held";
  S.rpcs.length = 0;
  S.insertError = null;
  S.held = { data: { reason: "seat_limit", intent: "existing", studio: STUDIO }, error: null };
  S.email.mockClear();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  logs.mockRestore();
  vi.unstubAllEnvs();
});

describe("a paid purchase put on hold reaches an operator", () => {
  it("stores one critical operator alert naming only the attempt, subscription, invoice, reason and studio", async () => {
    const response = await deliver("evt_held_1");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({
      severity: "critical",
      event: EVENT,
      studio_id: null,
      client_id: null,
      stripe_event_id: "evt_held_1",
      route: "/api/billing/webhook",
      safe_details: { attempt_id: ATTEMPT, subscription_id: "sub_held", invoice_id: "in_held", reason: "seat_limit", studio_id: STUDIO },
    });
    expect(S.rows[0].message).toContain("do not fit the plan that was paid");
    expect(Object.keys(S.rows[0].safe_details as object).sort()).toEqual(["attempt_id", "invoice_id", "reason", "studio_id", "subscription_id"]);
    expect(JSON.stringify(S.rows[0])).not.toMatch(new RegExp(`@|cus_held|${USER}`));
  });

  it("a reason that cannot be read still stores the alert, and says that it is not known", async () => {
    S.held = { data: null, error: { code: "57014" } };
    expect((await deliver("evt_held_1")).status).toBe(200);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({ safe_details: { reason: "not_read" } });
    expect(S.rows[0].message).toContain("Hone could not read why");
  });

  it("a redelivery of the same event leaves one alert and one operator email", async () => {
    expect((await deliver("evt_held_1")).status).toBe(200);
    expect((await deliver("evt_held_1")).status).toBe(200);
    expect(S.rows).toHaveLength(1);
    expect(S.email).toHaveBeenCalledTimes(1);
  });

  it("later and concurrent events for the same held purchase leave one alert and one operator email", async () => {
    await deliver("evt_held_1");
    const statuses = (await Promise.all([deliver("evt_held_2"), deliver("evt_held_3")])).map((r) => r.status);
    expect(statuses).toEqual([200, 200]);
    expect([...S.appliedEvents]).toEqual(expect.arrayContaining(["evt_held_1", "evt_held_2", "evt_held_3"]));
    expect(S.rows).toHaveLength(1);
    expect(S.email).toHaveBeenCalledTimes(1);
  });

  it.each([["is refused", { code: "57014" }], ["throws", "throw" as const]])(
    "when the insert %s the webhook answers 503 until a redelivery stores the alert, exactly once",
    async (_label, failure) => {
      S.insertError = failure;
      expect((await deliver("evt_held_1")).status).toBe(503);
      expect(S.rows).toHaveLength(0);
      const events = logs.mock.calls.map(([line]: unknown[]) => (JSON.parse(String(line)) as { event: string }).event);
      expect(events).toContain(EVENT);
      expect(S.email).toHaveBeenCalledTimes(1);
      expect((await deliver("evt_held_1")).status).toBe(503);
      S.insertError = null;
      expect((await deliver("evt_held_1")).status).toBe(200);
      expect((await deliver("evt_held_1")).status).toBe(200);
      expect(S.rows).toHaveLength(1);
      expect(S.rows[0]).toMatchObject({ event: EVENT, stripe_event_id: "evt_held_1", safe_details: { attempt_id: ATTEMPT } });
    },
  );

  it("a delivery that died after the database held the purchase is repaired by the redelivery", async () => {
    S.appliedEvents.add("evt_held_1");
    expect((await deliver("evt_held_1")).status).toBe(200);
    expect(S.rows).toHaveLength(1);
  });

  it.each(["paid", "expired"] as const)("a redelivery after the operator resolved the hold (%s) stores no held alert", async (state) => {
    S.appliedEvents.add("evt_held_1");
    S.attempt = state;
    await deliver("evt_held_1");
    expect(S.rows.filter((r) => r.event === EVENT)).toEqual([]);
    if (state === "paid") expect(S.rpcs).toContain("claim_hone_paid_signup_alert");
  });
});
