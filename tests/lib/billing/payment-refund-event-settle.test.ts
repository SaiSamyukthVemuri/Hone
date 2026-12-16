import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const S = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  attempt: null as Record<string, unknown> | null,
  readError: false,
  reads: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
  retrieve: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  getStripe: vi.fn(),
  alerts: [] as Array<Record<string, unknown>>,
  alertKept: true,
}));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: (...a: unknown[]) => S.getStripe(...a) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlertDurably: async (a: Record<string, unknown>) => { S.alerts.push(a); return S.alertKept; } }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table === "payment_refunds") throw new Error("service_role has no privilege on payment_refunds (0393); read it through read_payment_refund_for_event");
      const filters: Record<string, unknown> = {};
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => { filters[col] = val; return q; },
        maybeSingle: async () => {
          if (S.readError) return { data: null, error: { code: "57014" } };
          if (table === "payment_charge_attempts") {
            const a = S.attempt;
            return { data: a && a.id === filters.id && a.studio_id === filters.studio_id ? { ...a } : null, error: null };
          }
          throw new Error("unexpected table " + table);
        },
      };
      return q;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name !== "read_payment_refund_for_event") return S.rpc(name, args);
      S.reads.push(args);
      if (S.readError) return { data: null, error: { code: "57014" } };
      const found = [...S.rows.values()].filter((r) => (args.p_refund_id !== null ? r.id === args.p_refund_id : args.p_stripe_refund_id !== null && r.stripe_refund_id === args.p_stripe_refund_id));
      return { data: found.map((r) => ({ ...r })), error: null };
    },
  }),
}));
import Stripe from "stripe";
import { settleHoneRefundFromEvent, RefundEventSettleDeferredError } from "@/lib/billing/payment-refund-event-settle";

const ROW_ID = "11111111-1111-4111-8111-111111111111";
const baseRow = () => ({ id: ROW_ID, studio_id: "st-1", attempt_id: "att-1", amount_cents: 4000, currency: "usd", status: "pending_stripe", source: "hone", legacy: false, stripe_refund_id: null as string | null });
const baseAttempt = () => ({ id: "att-1", studio_id: "st-1", status: "succeeded", stripe_charge_id: "ch_1", stripe_account_id: "acct_1", stripe_livemode: false });
const stripeRefund = (over: Record<string, unknown> = {}) => ({ id: "re_1", object: "refund", amount: 4000, currency: "usd", charge: "ch_1", status: "succeeded", metadata: { hone_payment_refund_id: ROW_ID }, ...over }) as unknown as Stripe.Refund;
const evt = (id = "evt_1", over: Record<string, unknown> = {}) => ({ id, created: 1700000000, livemode: false, account: "acct_1", ...over }) as unknown as Stripe.Event;
const rpcNames = () => S.rpc.mock.calls.map((c) => c[0]);
const finishArgs = () => S.rpc.mock.calls.filter((c) => c[0] === "finish_payment_refund").map((c) => c[1]);

function databaseRpcs() {
  S.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    const row = S.rows.get(args.p_refund_id as string);
    if (!row) return { data: [{ result: "not_found" }], error: null };
    if (name === "record_refund_sent") {
      if (row.stripe_refund_id) return { data: [{ result: row.stripe_refund_id === args.p_stripe_refund_id ? "already_recorded" : "conflict" }], error: null };
      if (row.status !== "pending_stripe") return { data: [{ result: "already_settled" }], error: null };
      row.stripe_refund_id = args.p_stripe_refund_id;
      return { data: [{ result: "recorded" }], error: null };
    }
    if (name === "finish_payment_refund") {
      if (row.status !== "pending_stripe") return { data: [{ result: "already_settled" }], error: null };
      row.status = args.p_outcome;
      return { data: [{ result: args.p_outcome }], error: null };
    }
    throw new Error("unexpected rpc " + name);
  });
}

beforeEach(() => {
  S.rows.clear(); S.rows.set(ROW_ID, baseRow());
  S.attempt = baseAttempt();
  S.readError = false;
  S.reads.length = 0;
  S.rpc.mockReset(); databaseRpcs();
  S.retrieve.mockReset(); S.create.mockReset(); S.list.mockReset();
  S.getStripe.mockReset(); S.getStripe.mockResolvedValue({ refunds: { retrieve: S.retrieve, create: S.create, list: S.list } });
  S.alerts.length = 0; S.alertKept = true;
});

describe("a signed event settles Hone's own pending card refund from Stripe's current state", () => {
  it("records the Stripe id, then finishes succeeded; it retrieves by the event's refund id and never creates", async () => {
    S.retrieve.mockResolvedValue(stripeRefund());
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund({ status: "pending" }) })).toBe("succeeded");
    expect(S.getStripe).toHaveBeenCalledWith("st-1", "existing_account", { accountId: "acct_1", livemode: false });
    expect(S.retrieve).toHaveBeenCalledWith("re_1", undefined, { stripeAccount: "acct_1" });
    expect(S.create).not.toHaveBeenCalled();
    expect(rpcNames()).toEqual(["record_refund_sent", "finish_payment_refund"]);
    expect(finishArgs()).toEqual([expect.objectContaining({ p_refund_id: ROW_ID, p_outcome: "succeeded", p_stripe_refund_id: "re_1", p_stripe_refund_status: "succeeded", p_platform_fee_returned_cents: null })]);
    expect(S.rows.get(ROW_ID)?.status).toBe("succeeded");
    expect(S.alerts).toEqual([]);
  });

  it("a duplicate event after settlement writes nothing and asks Stripe nothing", async () => {
    S.retrieve.mockResolvedValue(stripeRefund());
    await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt("evt_1"), refund: stripeRefund() });
    S.rpc.mockClear(); S.retrieve.mockClear();
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt("evt_1"), refund: stripeRefund() })).toBe("already_settled");
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt("evt_2"), refund: stripeRefund() })).toBe("already_settled");
    expect(S.rpc).not.toHaveBeenCalled();
    expect(S.retrieve).not.toHaveBeenCalled();
  });

  it("two copies racing: the second finish answers already_settled and the row settles once", async () => {
    S.retrieve.mockResolvedValue(stripeRefund());
    const [a, b] = await Promise.all([
      settleHoneRefundFromEvent({ attemptId: "att-1", event: evt("evt_1"), refund: stripeRefund() }),
      settleHoneRefundFromEvent({ attemptId: "att-1", event: evt("evt_1"), refund: stripeRefund() }),
    ]);
    expect([a, b].sort()).toEqual(["already_settled", "succeeded"]);
    expect(finishArgs().filter((x) => x.p_outcome === "succeeded")).toHaveLength(2);
    expect(S.rows.get(ROW_ID)?.status).toBe("succeeded");
  });

  it("reordered: an OLDER pending event that arrives after Stripe settled still records Stripe's current outcome", async () => {
    S.retrieve.mockResolvedValue(stripeRefund({ status: "succeeded" }));
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt("evt_old"), refund: stripeRefund({ status: "pending" }) })).toBe("succeeded");
  });

  it("reordered: an event that says succeeded while Stripe now says pending finishes nothing", async () => {
    S.retrieve.mockResolvedValue(stripeRefund({ status: "pending" }));
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund({ status: "succeeded" }) })).toBe("pending");
    expect(rpcNames()).toEqual(["record_refund_sent"]);
    expect(S.rows.get(ROW_ID)?.status).toBe("pending_stripe");
  });

  it("a refund Stripe failed is finished failed, with a closed failure code", async () => {
    S.retrieve.mockResolvedValue(stripeRefund({ status: "failed", failure_reason: "expired_or_canceled_card" }));
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund({ status: "failed" }) })).toBe("failed");
    expect(finishArgs()).toEqual([expect.objectContaining({ p_outcome: "failed", p_failure_code: "expired_or_canceled_card", p_stripe_refund_status: "failed" })]);
  });

  it("a row that already holds this Stripe id is finished without recording it again", async () => {
    S.rows.get(ROW_ID)!.stripe_refund_id = "re_1";
    S.retrieve.mockResolvedValue(stripeRefund());
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund() })).toBe("succeeded");
    expect(rpcNames()).toEqual(["finish_payment_refund"]);
  });

  it("ignores the same charge's failed legacy mirror and still settles the new partial refund", async () => {
    S.rows.set("legacy", { ...baseRow(), id: "legacy", legacy: true, status: "failed", stripe_refund_id: "re_old" });
    const event = evt();
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event, refund: stripeRefund({ id: "re_old", metadata: {} }) })).toBe("not_hone");
    expect(S.retrieve).not.toHaveBeenCalled();
    expect(S.rpc).not.toHaveBeenCalled();
    expect(S.alerts).toEqual([]);
    S.retrieve.mockResolvedValue(stripeRefund());
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event, refund: stripeRefund() })).toBe("succeeded");
    expect(S.alerts).toEqual([]);
  });

  it("still alerts on a legacy refund linked to a different attempt", async () => {
    S.rows.set("legacy", { ...baseRow(), id: "legacy", attempt_id: "other", legacy: true, stripe_refund_id: "re_old" });
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund({ id: "re_old", metadata: {} }) })).toBe("refused");
    expect(S.alerts).toHaveLength(1);
  });

  it("an event with no Hone metadata finds the row by its stored Stripe id", async () => {
    S.rows.get(ROW_ID)!.stripe_refund_id = "re_1";
    S.retrieve.mockResolvedValue(stripeRefund());
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund({ metadata: {} }) })).toBe("succeeded");
  });

  it("a refund Hone did not make (no metadata, no stored id) is not Hone's: no Stripe call, no write, no alert", async () => {
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund({ id: "re_dash", metadata: {} }) })).toBe("not_hone");
    expect(S.retrieve).not.toHaveBeenCalled();
    expect(S.rpc).not.toHaveBeenCalled();
    expect(S.alerts).toEqual([]);
  });
});

describe("anything that does not match is a no-op plus an operator alert, never a write", () => {
  const expectRefused = async (reason: string, refund = stripeRefund(), event = evt()) => {
    expect(await settleHoneRefundFromEvent({ attemptId: "att-1", event, refund })).toBe("refused");
    expect(S.rpc).not.toHaveBeenCalled();
    expect(S.create).not.toHaveBeenCalled();
    expect(S.alerts).toEqual([expect.objectContaining({ severity: "critical", event: "payment_refund_event_settle_refused", stripeEventId: event.id,
      safeDetails: expect.objectContaining({ attempt_id: "att-1", refusal: reason }) })]);
    if (S.rows.has(ROW_ID)) expect(S.rows.get(ROW_ID)).toEqual(expect.objectContaining({ status: "pending_stripe", stripe_refund_id: S.rows.get(ROW_ID)!.stripe_refund_id }));
  };
  it.each([
    ["amount_mismatch", { amount: 4001 }],
    ["amount_mismatch", { currency: "cad" }],
    ["charge_mismatch", { charge: "ch_other" }],
    ["charge_mismatch", { id: "re_other" }],
    ["metadata_mismatch", { metadata: { hone_payment_refund_id: "22222222-2222-4222-8222-222222222222" } }],
  ])("Stripe's refund disagrees with the row: %s %j", async (reason, over) => {
    S.retrieve.mockResolvedValue(stripeRefund(over));
    await expectRefused(reason);
  });
  it("an unknown refund id at Stripe (resource_missing)", async () => {
    S.retrieve.mockRejectedValue(Stripe.errors.StripeError.generate({ type: "invalid_request_error", code: "resource_missing", message: "x", statusCode: 404 } as never));
    await expectRefused("unknown_refund_id");
  });
  it("metadata naming a refund row that does not exist", async () => {
    S.rows.clear();
    await expectRefused("unknown_refund_row");
    expect(S.retrieve).not.toHaveBeenCalled();
  });
  it("metadata that is not a refund row id", async () => {
    await expectRefused("metadata_not_a_refund_row", stripeRefund({ metadata: { hone_payment_refund_id: "not-a-uuid" } }));
  });
  it("a row of another payment", async () => {
    S.rows.get(ROW_ID)!.attempt_id = "att-2";
    await expectRefused("row_not_this_payment");
  });
  it("a row that stores a different Stripe refund", async () => {
    S.rows.get(ROW_ID)!.stripe_refund_id = "re_other";
    await expectRefused("stored_refund_mismatch");
  });
  it("an event from another connected account", async () => {
    await expectRefused("account_mismatch", stripeRefund(), evt("evt_1", { account: "acct_other" }));
  });
  it("an event from the other Stripe mode", async () => {
    await expectRefused("mode_mismatch", stripeRefund(), evt("evt_1", { livemode: true }));
  });
  it("an alert that cannot be kept defers the event (the route answers 500 and Stripe redelivers)", async () => {
    S.alertKept = false;
    S.retrieve.mockResolvedValue(stripeRefund({ amount: 1 }));
    await expect(settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund() })).rejects.toBeInstanceOf(RefundEventSettleDeferredError);
  });
});

describe("a temporary failure defers the event and writes nothing", () => {
  it("Stripe unreachable", async () => {
    S.retrieve.mockRejectedValue(Stripe.errors.StripeError.generate({ type: "api_error", message: "x", statusCode: 500 } as never));
    await expect(settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund() })).rejects.toBeInstanceOf(RefundEventSettleDeferredError);
    expect(S.rpc).not.toHaveBeenCalled();
  });
  it("the row is read through the service-role function: by the metadata id when present, otherwise by the Stripe refund id only", async () => {
    S.retrieve.mockResolvedValue(stripeRefund({ status: "pending" }));
    await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund() });
    await settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund({ metadata: {} }) });
    expect(S.reads).toEqual([{ p_refund_id: ROW_ID, p_stripe_refund_id: null }, { p_refund_id: null, p_stripe_refund_id: "re_1" }]);
  });
  it("the database cannot read the row", async () => {
    S.readError = true;
    await expect(settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund() })).rejects.toBeInstanceOf(RefundEventSettleDeferredError);
    expect(S.retrieve).not.toHaveBeenCalled();
  });
  it("the finish command errors", async () => {
    S.retrieve.mockResolvedValue(stripeRefund());
    S.rpc.mockImplementation(async (name: string) => name === "finish_payment_refund" ? { data: null, error: { code: "57014" } } : { data: [{ result: "recorded" }], error: null });
    await expect(settleHoneRefundFromEvent({ attemptId: "att-1", event: evt(), refund: stripeRefund() })).rejects.toBeInstanceOf(RefundEventSettleDeferredError);
  });
});
