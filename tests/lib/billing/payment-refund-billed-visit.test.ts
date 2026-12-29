import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  stripeClients: 0,
  refundCalls: 0,
  updates: [] as Array<Record<string, unknown>>,
  rpcs: [] as string[],
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {} }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: () => {
    db.stripeClients += 1;
    return {
      refunds: {
        create: async () => {
          db.refundCalls += 1;
          return { id: "re_1", amount: 12000, currency: "cad", status: "succeeded", charge: "ch_1", payment_intent: "pi_1" };
        },
      },
    };
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (name: string) => {
      db.rpcs.push(name);
      Object.assign(db.row, { refund_status: "succeeded", stripe_refund_id: "re_1", refunded_at: "2026-12-10T10:00:00.000Z" });
      return { data: [{ result: "reconciled" }], error: null };
    },
    from(table: string) {
      let op: "select" | "update" = "select";
      let columns: string[] | null = null;
      const q: Record<string, unknown> = {};
      q.select = (cols?: string) => {
        if (op === "select" && typeof cols === "string" && cols !== "*") columns = cols.split(",").map((c) => c.trim());
        return q;
      };
      q.update = (p: Record<string, unknown>) => {
        op = "update";
        db.updates.push(p);
        Object.assign(db.row, p);
        return q;
      };
      q.eq = () => q;
      q.is = () => q;
      q.or = () => q;
      q.maybeSingle = async () =>
        table === "payment_charge_attempts"
          ? { data: Object.fromEntries((columns ?? Object.keys(db.row)).map((c) => [c, db.row[c]])), error: null }
          : { data: { role: "owner" }, error: null };
      q.then = (resolve: (v: unknown) => unknown) =>
        resolve({ data: op === "update" ? [{ id: db.row.id }] : [], error: null });
      return q;
    },
  }),
}));
const { refundPaymentChargeAttempt } = await import("@/lib/billing/payment-refund");
beforeEach(() => {
  db.stripeClients = 0;
  db.refundCalls = 0;
  db.updates = [];
  db.rpcs = [];
  db.row = {
    id: "att-1",
    studio_id: "studio-1",
    client_id: "client-1",
    charge_reason: "session_payment",
    status: "succeeded",
    amount_cents: 12000,
    currency: "cad",
    stripe_livemode: false,
    stripe_account_id: "acct_1",
    stripe_customer_id: "cus_1",
    stripe_payment_intent_id: "pi_1",
    stripe_charge_id: "ch_1",
    charged_at: "2026-12-01T10:00:00.000Z",
    refund_status: null,
    refund_amount_cents: null,
    refunded_at: null,
    stripe_refund_id: null,
    stripe_refund_status: null,
    stripe_refund_event_created: null,
    stripe_refund_event_id: null,
    visit_bill_id: null,
  };
});
const refund = () =>
  refundPaymentChargeAttempt({ attemptId: "att-1", studioId: "studio-1", practitionerId: "p-1" });
describe("the older whole-payment refund refuses a card payment on a visit bill (HON-199)", () => {
  it("a billed card payment id is refused with a typed result before any Stripe call or write", async () => {
    db.row.visit_bill_id = "bill-1";
    const out = await refund();
    expect(out).toEqual({
      ok: false,
      outcome: "visit_billed",
      message:
        "This visit is paid through the visit bill. Refund a payment from Payments for this visit (open Quick checkout from the calendar or dashboard).",
    });
    expect(db.stripeClients).toBe(0);
    expect(db.refundCalls).toBe(0);
    expect(db.updates).toEqual([]);
    expect(db.rpcs).toEqual([]);
    expect(db.row.refund_status).toBeNull();
  });
  it("control: an unbilled payment still refunds through Stripe and records the outcome", async () => {
    const out = await refund();
    expect(out).toMatchObject({ ok: true, outcome: "succeeded", stripeRefundId: "re_1", refundAmountCents: 12000 });
    expect(db.refundCalls).toBe(1);
    expect(db.updates[0]).toMatchObject({ refund_status: "pending_stripe" });
    expect(db.rpcs).toEqual(["reconcile_bound_payment_event"]);
  });
});
