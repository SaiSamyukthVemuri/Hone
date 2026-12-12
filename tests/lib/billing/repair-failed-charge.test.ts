import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-196: the operator's "Record as paid" path. Stripe is a fake client here; the database command is a recorded stub. The command's own
// refusals are proved on a real database by tests/db/failed-charge-repair-0459.db.test.ts.
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const OPERATOR = "22222222-2222-4222-8222-222222222222";
const PRACTITIONER = "44444444-4444-4444-8444-444444444444";
const PI = "pi_test_failed_then_paid";
const CH = "ch_test_failed_then_paid";

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  readError: null as unknown,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcReply: { data: [{ result: "repaired" }], error: null } as { data: unknown; error: unknown },
  piReply: null as unknown,
  piError: null as unknown,
  chargeReply: null as unknown,
  piRetrieves: 0,
  stripeWrites: 0,
  receipts: [] as Array<Record<string, unknown>>,
  receiptReply: { ok: true } as unknown,
  livemode: false,
}));

const fakeStripe = {
  paymentIntents: {
    retrieve: async (id: string) => {
      h.piRetrieves += 1;
      if (h.piError) throw h.piError;
      return h.piReply ?? { id };
    },
    create: async () => {
      h.stripeWrites += 1;
      throw new Error("the repair must never create a PaymentIntent");
    },
    confirm: async () => {
      h.stripeWrites += 1;
      throw new Error("the repair must never confirm a PaymentIntent");
    },
    cancel: async () => {
      h.stripeWrites += 1;
      throw new Error("the repair must never cancel a PaymentIntent");
    },
  },
  charges: {
    retrieve: async () => h.chargeReply,
  },
  refunds: {
    create: async () => {
      h.stripeWrites += 1;
      throw new Error("the repair must never refund");
    },
  },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => h.livemode }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: async () => fakeStripe }));
vi.mock("@/lib/billing/payment-receipt", () => ({
  sendPaymentChargeReceipt: async (args: Record<string, unknown>) => {
    h.receipts.push(args);
    if (h.receiptReply instanceof Error) throw h.receiptReply;
    return h.receiptReply;
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from() {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: h.row, error: h.readError });
      return q;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.rpcCalls.push({ fn, args });
      return h.rpcReply;
    },
  }),
}));

const { repairFailedCharge } = await import("@/lib/billing/repair-failed-charge");

const ROW = {
  id: ATTEMPT, studio_id: STUDIO, status: "failed", amount_cents: 22500, currency: "cad", stripe_livemode: false,
  stripe_account_id: "acct_test_1", stripe_customer_id: "cus_test_1", stripe_payment_intent_id: PI, stripe_charge_id: null,
  created_by_practitioner_id: PRACTITIONER,
};
const pi = (over: Record<string, unknown> = {}) => ({
  id: PI, object: "payment_intent", status: "succeeded", amount: 22500, amount_received: 22500, currency: "cad", livemode: false,
  customer: "cus_test_1", latest_charge: CH, ...over,
});
const charge = (over: Record<string, unknown> = {}) => ({
  id: CH, object: "charge", status: "succeeded", paid: true, captured: true, amount_captured: 22500, amount_refunded: 0, refunded: false,
  created: 1764603000, payment_intent: PI, ...over,
});
const run = () => repairFailedCharge({ attemptId: ATTEMPT, operatorId: OPERATOR, reason: "Stripe shows it paid" });

beforeEach(() => {
  h.row = { ...ROW };
  h.readError = null;
  h.rpcCalls = [];
  h.rpcReply = { data: [{ result: "repaired" }], error: null };
  h.piReply = pi();
  h.piError = null;
  h.chargeReply = charge();
  h.piRetrieves = 0;
  h.stripeWrites = 0;
  h.receipts = [];
  h.receiptReply = { ok: true };
  h.livemode = false;
});

describe("repairFailedCharge: Stripe is the source of truth", () => {
  it("a succeeded, unrefunded PaymentIntent for exactly this charge is passed to the command as evidence, on Stripe's charge date", async () => {
    expect(await run()).toMatchObject({ outcome: "repaired" });
    expect(h.rpcCalls).toHaveLength(1);
    const call = h.rpcCalls[0];
    expect(call.fn).toBe("repair_failed_charge_as_paid");
    expect(call.args).toMatchObject({ p_attempt_id: ATTEMPT, p_operator_id: OPERATOR, p_reason: "Stripe shows it paid" });
    expect(call.args.p_evidence).toEqual({
      studio_id: STUDIO, stripe_account_id: "acct_test_1", livemode: false, customer_id: "cus_test_1", payment_intent_id: PI,
      payment_intent_status: "succeeded", charge_id: CH, amount_received_cents: 22500, amount_refunded_cents: 0, currency: "cad",
      charged_at: new Date(1764603000 * 1000).toISOString(),
    });
    expect(h.stripeWrites).toBe(0);
  });

  it.each([
    ["processing", { status: "processing" }],
    ["requires_payment_method", { status: "requires_payment_method" }],
    ["canceled", { status: "canceled" }],
  ])("a PaymentIntent that is %s is not paid: nothing is recorded", async (_s, over) => {
    h.piReply = pi(over);
    expect((await run()).outcome).toBe("stripe_not_paid");
    expect(h.rpcCalls).toEqual([]);
  });

  it.each([
    ["a different intent id", { id: "pi_other" }],
    ["a different amount", { amount_received: 100 }],
    ["a different currency", { currency: "usd" }],
    ["a different customer", { customer: "cus_other" }],
    ["the other mode", { livemode: true }],
    ["no charge", { latest_charge: null }],
  ])("%s is an identity mismatch: nothing is recorded", async (_l, over) => {
    h.piReply = pi(over);
    expect((await run()).outcome).toBe("identity_mismatch");
    expect(h.rpcCalls).toEqual([]);
  });

  it.each([
    ["partly refunded", { amount_refunded: 100 }],
    ["fully refunded", { amount_refunded: 22500, refunded: true }],
  ])("a %s charge goes to manual handling: nothing is recorded", async (_l, over) => {
    h.chargeReply = charge(over);
    expect((await run()).outcome).toBe("stripe_refunded");
    expect(h.rpcCalls).toEqual([]);
  });

  it("a disputed charge goes to manual handling: nothing is recorded", async () => {
    h.chargeReply = charge({ disputed: true });
    expect((await run()).outcome).toBe("stripe_disputed");
    expect(h.rpcCalls).toEqual([]);
  });

  it("a charge that belongs to another intent is an identity mismatch", async () => {
    h.chargeReply = charge({ payment_intent: "pi_other" });
    expect((await run()).outcome).toBe("identity_mismatch");
    expect(h.rpcCalls).toEqual([]);
  });

  it("Stripe unreachable: nothing is recorded and nothing is retried against Stripe", async () => {
    h.piError = new Error("network");
    expect((await run()).outcome).toBe("stripe_unreadable");
    expect(h.rpcCalls).toEqual([]);
  });

  it("a row from the other Stripe mode, or with no stored intent or account, never reaches Stripe", async () => {
    for (const over of [{ stripe_livemode: true }, { stripe_payment_intent_id: null }, { stripe_account_id: null }]) {
      h.row = { ...ROW, ...over };
      h.piRetrieves = 0;
      expect((await run()).outcome).toBe("identity_mismatch");
      expect(h.piRetrieves).toBe(0);
    }
    expect(h.rpcCalls).toEqual([]);
  });

  it("an unknown attempt is not_found", async () => {
    h.row = null;
    expect((await run()).outcome).toBe("not_found");
    expect(h.piRetrieves).toBe(0);
  });
});

describe("repairFailedCharge: receipts and repeats", () => {
  it("repaired: the client gets the normal receipt exactly once, from the practitioner who made the charge", async () => {
    await run();
    expect(h.receipts).toEqual([{ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: PRACTITIONER }]);
  });

  it("no double collection: a repair and its repeat make no Stripe write, and the client gets one receipt in total", async () => {
    expect((await run()).outcome).toBe("repaired");
    h.row = { ...ROW, status: "succeeded" };
    h.rpcReply = { data: [{ result: "already_repaired" }], error: null };
    expect((await run()).outcome).toBe("already_repaired");
    expect(h.stripeWrites).toBe(0);
    expect(h.receipts).toHaveLength(1);
  });

  it("a receipt already sent for this charge is reported as sent: nothing is re-sent and nobody is told to resend", async () => {
    h.receiptReply = { ok: false, reason: "already_sent" };
    expect(await run()).toMatchObject({ outcome: "repaired", receipt: "sent" });
    expect(h.receipts).toHaveLength(1);
  });

  it("a sent receipt is reported as sent", async () => {
    expect(await run()).toMatchObject({ outcome: "repaired", receipt: "sent" });
  });

  it.each(["send_failed_retryable", "send_failed_terminal", "client_email_missing"])(
    "a receipt that definitely did not go (%s) does not undo the repair and is reported as not sent",
    async (reason) => {
      h.receiptReply = { ok: false, reason };
      expect(await run()).toMatchObject({ outcome: "repaired", receipt: "not_sent" });
    },
  );

  it("no practitioner on the charge: no receipt is attempted, reported as not sent", async () => {
    h.row = { ...ROW, created_by_practitioner_id: null };
    expect(await run()).toMatchObject({ outcome: "repaired", receipt: "not_sent" });
    expect(h.receipts).toEqual([]);
  });

  it.each(["send_ambiguous_state_not_recorded", "sent_but_record_update_failed", "in_flight"])(
    "a receipt whose delivery is unknown (%s) is reported as uncertain, never as not sent, so nobody is told to resend",
    async (reason) => {
      h.receiptReply = { ok: false, reason };
      expect(await run()).toMatchObject({ outcome: "repaired", receipt: "uncertain" });
      expect(h.receipts, "an ambiguous delivery is never retried").toHaveLength(1);
    },
  );

  it("a receipt send that throws is uncertain: it may have reached the provider", async () => {
    h.receiptReply = new Error("provider timeout");
    expect(await run()).toMatchObject({ outcome: "repaired", receipt: "uncertain" });
  });

  it.each(["already_repaired", "not_failed", "identity_mismatch", "collected_elsewhere", "exceeds_balance", "not_found", "invalid_input"])(
    "the command's %s is returned as is, and no receipt is sent",
    async (result) => {
      h.rpcReply = { data: [{ result }], error: null };
      expect((await run()).outcome).toBe(result);
      expect(h.receipts).toEqual([]);
    },
  );

  it("an unknown command answer is refused, never treated as a repair", async () => {
    h.rpcReply = { data: [{ result: "something_new" }], error: null };
    expect((await run()).outcome).toBe("refused");
    expect(h.receipts).toEqual([]);
  });

  it("a row already succeeded skips Stripe and asks the command, which answers already_repaired or not_failed", async () => {
    h.row = { ...ROW, status: "succeeded" };
    h.rpcReply = { data: [{ result: "already_repaired" }], error: null };
    expect((await run()).outcome).toBe("already_repaired");
    expect(h.piRetrieves).toBe(0);
    expect(h.receipts).toEqual([]);
  });

  it("a database error is thrown, never reported as a refusal or a repair", async () => {
    h.rpcReply = { data: null, error: { code: "57014", message: "canceling statement" } };
    await expect(run()).rejects.toThrow(/repair_failed_charge_command_failed/);
    expect(h.receipts).toEqual([]);
  });
});
