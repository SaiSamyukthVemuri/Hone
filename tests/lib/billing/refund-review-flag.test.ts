import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const S = vi.hoisted(() => ({ rpc: vi.fn(), alerts: [] as Array<Record<string, unknown>>, alertKept: true as boolean }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: (n: string, a: unknown) => S.rpc(n, a) }) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlertDurably: async (a: Record<string, unknown>) => { S.alerts.push(a); return S.alertKept; } }));
vi.mock("@/lib/stripe/webhook-platform", () => ({ webhookStripe: () => { throw new Error("unit tests pass their own fetcher"); } }));
const settle = vi.hoisted(() => vi.fn(async () => "succeeded"));
vi.mock("@/lib/billing/payment-refund-event-settle", () => ({ settleHoneRefundFromEvent: settle }));
import { flagChargeRefunds, flagStandaloneRefund, noRow, recordBilledRefundOperatorAlert, REFUND_REVIEW_ALERT_ROUTE } from "@/lib/billing/refund-review-flag";
import type Stripe from "stripe";
const event = { id: "evt_1", created: 1700000000 } as unknown as Stripe.Event;
const charge = (refunds: unknown) => ({ id: "ch_1", refunds }) as unknown as Stripe.Charge;
const list = (data: unknown[], has_more = false) => ({ object: "list", has_more, data });
const re = (id: string, amount: number, meta: Record<string, string> = {}) => ({ id, amount, status: "succeeded", currency: "cad", metadata: meta });
const reasons = () => S.rpc.mock.calls.map((c) => (c[1] as Record<string, unknown>).p_reason_code);
beforeEach(() => { S.rpc.mockReset(); S.alerts.length = 0; S.alertKept = true; settle.mockClear(); });
describe("flagChargeRefunds", () => {
  it("passes EVERY refund in the list on its own, with the raw values and the metadata locator", async () => {
    S.rpc.mockResolvedValue({ data: [{ result: "flagged" }], error: null });
    const out = await flagChargeRefunds("att-1", event, charge(list([re("re_a", 3000), re("re_b", 4000, { hone_payment_refund_id: "11111111-1111-4111-8111-111111111111" })])));
    expect(out).toEqual({ kind: "billed", failClosed: null });
    expect(S.rpc.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ p_attempt_id: "att-1", p_stripe_refund_id: "re_a", p_amount_cents: 3000, p_currency: "cad", p_hone_refund_id: null, p_reason_code: "partial_dashboard_refund" }),
      expect.objectContaining({ p_stripe_refund_id: "re_b", p_amount_cents: 4000, p_hone_refund_id: "11111111-1111-4111-8111-111111111111" }),
    ]);
  });
  it("a legacy visit answers not_billed on the first refund: the older path and its alert run, nothing else is asked", async () => {
    S.rpc.mockResolvedValue({ data: [{ result: "not_billed" }], error: null });
    expect(await flagChargeRefunds("att-1", event, charge(list([re("re_a", 3000), re("re_b", 1000)])))).toEqual({ kind: "not_billed" });
    expect(S.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["has_more", list([re("re_a", 3000)], true)],
    ["a missing list", null],
    ["a list object that is not a list", { object: "x", has_more: false, data: [] }],
  ])("%s fails closed: one list_incomplete call, no per-refund decision", async (_n, refunds) => {
    S.rpc.mockResolvedValue({ data: [{ result: "billed" }], error: null });
    expect(await flagChargeRefunds("att-1", event, charge(refunds))).toEqual({ kind: "billed", failClosed: "list_incomplete" });
    expect(reasons()).toEqual(["list_incomplete"]);
  });
  it("a refund the database could not place (unknown_payment, invalid_input) fails closed", async () => {
    S.rpc.mockResolvedValue({ data: [{ result: "unknown_payment" }], error: null });
    expect(await flagChargeRefunds("att-1", event, charge(list([re("re_a", 3000)])))).toEqual({ kind: "billed", failClosed: "unplaceable_refund" });
  });
  it("a database that cannot answer THROWS (the route answers 500 and Stripe redelivers); it is never read as not billed", async () => {
    S.rpc.mockResolvedValue({ data: null, error: { code: "57014" } });
    await expect(flagChargeRefunds("att-1", event, charge(list([re("re_a", 3000)])))).rejects.toThrow(/unrecorded/);
    S.rpc.mockResolvedValue({ data: [], error: null });
    await expect(flagChargeRefunds("att-1", event, charge(list([re("re_a", 3000)])))).rejects.toThrow(/unrecorded/);
  });
});
describe("flagChargeRefunds when the event OMITS the refund list", () => {
  const acctEvent = (id = "evt_1") => ({ id, created: 1700000000, account: "acct_1" }) as unknown as Stripe.Event;
  const omitted = () => ({ id: "ch_1" }) as unknown as Stripe.Charge;
  const reOn = (id: string, amount: number, chargeId = "ch_1", meta: Record<string, string> = {}) => ({ object: "refund", charge: chargeId, ...re(id, amount, meta) });
  const fetcherOf = (value: unknown) => vi.fn(async () => value as Stripe.ApiList<Stripe.Refund>);
  it("charge-level event FIRST: the fetched list is placed refund by refund (a Hone refund is known, a Stripe-side one opens the review); no alert", async () => {
    S.rpc.mockResolvedValueOnce({ data: [{ result: "known" }], error: null }).mockResolvedValueOnce({ data: [{ result: "flagged" }], error: null });
    const fetcher = fetcherOf(list([reOn("re_hone", 4000, "ch_1", { hone_payment_refund_id: "11111111-1111-4111-8111-111111111111" }), reOn("re_dash", 1500)]));
    expect(await flagChargeRefunds("att-1", acctEvent(), omitted(), fetcher)).toEqual({ kind: "billed", failClosed: null });
    expect(fetcher).toHaveBeenCalledWith("ch_1", "acct_1");
    expect(S.rpc.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ p_stripe_refund_id: "re_hone", p_amount_cents: 4000, p_hone_refund_id: "11111111-1111-4111-8111-111111111111", p_reason_code: "partial_dashboard_refund" }),
      expect.objectContaining({ p_stripe_refund_id: "re_dash", p_amount_cents: 1500, p_hone_refund_id: null, p_reason_code: "partial_dashboard_refund" }),
    ]);
    expect(reasons()).not.toContain("list_incomplete");
  });
  it("DUPLICATE delivery: the same event placed twice is answered already_flagged / known the second time, still no alert", async () => {
    const fetcher = fetcherOf(list([reOn("re_dash", 1500)]));
    S.rpc.mockResolvedValueOnce({ data: [{ result: "flagged" }], error: null });
    expect(await flagChargeRefunds("att-1", acctEvent("evt_dup"), omitted(), fetcher)).toEqual({ kind: "billed", failClosed: null });
    S.rpc.mockResolvedValueOnce({ data: [{ result: "already_flagged" }], error: null });
    expect(await flagChargeRefunds("att-1", acctEvent("evt_dup"), omitted(), fetcher)).toEqual({ kind: "billed", failClosed: null });
    expect(S.rpc.mock.calls.map((c) => (c[1] as Record<string, unknown>).p_event_id)).toEqual(["evt_dup", "evt_dup"]);
  });
  it.each([
    ["Stripe's own list says has_more", list([reOn("re_a", 3000)], true)],
    ["a fetched refund names another charge", list([reOn("re_a", 3000, "ch_other")])],
    ["a fetched entry is not a refund", list([{ object: "charge", id: "ch_x" }])],
    ["the fetched value is not a list", { object: "x", has_more: false, data: [] }],
  ])("GENUINELY incomplete evidence (%s) still fails closed with list_incomplete", async (_n, fetched) => {
    S.rpc.mockResolvedValue({ data: [{ result: "billed" }], error: null });
    expect(await flagChargeRefunds("att-1", acctEvent(), omitted(), fetcherOf(fetched))).toEqual({ kind: "billed", failClosed: "list_incomplete" });
    expect(reasons()).toEqual(["list_incomplete"]);
  });
  it("an event that CARRIES an incomplete list is refused without fetching: the event's own evidence is never replaced", async () => {
    S.rpc.mockResolvedValue({ data: [{ result: "billed" }], error: null });
    const fetcher = fetcherOf(list([reOn("re_a", 3000)]));
    expect(await flagChargeRefunds("att-1", acctEvent(), charge(list([re("re_a", 3000)], true)), fetcher)).toEqual({ kind: "billed", failClosed: "list_incomplete" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("an event with no connected account never fetches and fails closed", async () => {
    S.rpc.mockResolvedValue({ data: [{ result: "billed" }], error: null });
    const fetcher = fetcherOf(list([reOn("re_a", 3000)]));
    expect(await flagChargeRefunds("att-1", event, omitted(), fetcher)).toEqual({ kind: "billed", failClosed: "list_incomplete" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("a failed Stripe read THROWS the retryable error (Stripe redelivers); nothing is placed and no alert is written", async () => {
    const fetcher = vi.fn(async () => { throw new Error("network"); });
    await expect(flagChargeRefunds("att-1", acctEvent(), omitted(), fetcher)).rejects.toThrow(/unrecorded/);
    expect(S.rpc).not.toHaveBeenCalled();
    expect(S.alerts).toEqual([]);
  });
});
describe("flagStandaloneRefund and noRow", () => {
  it("a standalone refund event is flagged from the refund object; the refusal path asks with its own reason and writes nothing", async () => {
    S.rpc.mockResolvedValue({ data: [{ result: "known" }], error: null });
    expect(await flagStandaloneRefund("att-1", event, re("re_a", 2500) as unknown as Stripe.Refund)).toEqual({ kind: "billed", failClosed: null });
    S.rpc.mockResolvedValue({ data: [{ result: "billed" }], error: null });
    expect(await noRow("att-1", event, "refund_evidence_refused")).toEqual({ kind: "billed", failClosed: "refund_evidence_refused" });
    expect(reasons()).toEqual(["partial_dashboard_refund", "refund_evidence_refused"]);
  });
});
describe("the operator alert of a billed fail-closed case", () => {
  it("carries NO studio, client or visit, a fixed route and message and a closed reason", async () => {
    await recordBilledRefundOperatorAlert("att-1", event, "list_incomplete");
    expect(S.alerts).toHaveLength(1);
    const a = S.alerts[0];
    expect(a).toMatchObject({ severity: "critical", event: "billed_refund_list_incomplete", route: REFUND_REVIEW_ALERT_ROUTE, stripeEventId: "evt_1", safeDetails: { attempt_id: "att-1", reason: "list_incomplete" } });
    for (const k of ["studioId", "clientId", "appointmentId", "resolutionNote"]) expect(a, k).not.toHaveProperty(k);
    expect(Object.keys(a.safeDetails as object).sort()).toEqual(["attempt_id", "reason"]);
  });
  it("throws when the alert could not be kept, so the event is redelivered", async () => {
    S.alertKept = false;
    await expect(recordBilledRefundOperatorAlert("att-1", event, "unplaceable_refund")).rejects.toThrow(/unrecorded/);
  });
});

describe("a refund the ledger already knows is settled from the event (HON-122)", () => {
  const hone = { hone_payment_refund_id: "11111111-1111-4111-8111-111111111111" };
  it.each(["known", "ignored"])("standalone event answered %s: the pending Hone row is settled from Stripe", async (answer) => {
    S.rpc.mockResolvedValue({ data: [{ result: answer }], error: null });
    const r = re("re_hone", 4000, hone) as unknown as Stripe.Refund;
    expect(await flagStandaloneRefund("att-1", event, r)).toEqual({ kind: "billed", failClosed: null });
    expect(settle).toHaveBeenCalledWith({ attemptId: "att-1", event, refund: r });
  });
  it.each(["flagged", "already_flagged", "auto_closed", "covered", "not_billed", "unknown_payment"])("an answer of %s settles nothing", async (answer) => {
    S.rpc.mockResolvedValue({ data: [{ result: answer }], error: null });
    await flagStandaloneRefund("att-1", event, re("re_x", 4000, hone) as unknown as Stripe.Refund);
    await flagChargeRefunds("att-1", event, charge(list([re("re_x", 4000, hone)])));
    expect(settle).not.toHaveBeenCalled();
  });
  it("a charge event settles each known refund in its list, and only those", async () => {
    S.rpc.mockResolvedValueOnce({ data: [{ result: "known" }], error: null }).mockResolvedValueOnce({ data: [{ result: "flagged" }], error: null });
    const list2 = list([re("re_hone", 4000, hone), re("re_dash", 1500)]);
    expect(await flagChargeRefunds("att-1", event, charge(list2))).toEqual({ kind: "billed", failClosed: null });
    expect(settle.mock.calls.map((c) => (c as unknown as [{ refund: { id: string } }])[0].refund.id)).toEqual(["re_hone"]);
  });
  it("a settle that must be retried propagates, so the route answers 500 and Stripe redelivers", async () => {
    S.rpc.mockResolvedValue({ data: [{ result: "known" }], error: null });
    settle.mockRejectedValueOnce(new Error("stripe_webhook_refund_settle_deferred"));
    await expect(flagStandaloneRefund("att-1", event, re("re_hone", 4000, hone) as unknown as Stripe.Refund)).rejects.toThrow(/settle_deferred/);
  });
});
