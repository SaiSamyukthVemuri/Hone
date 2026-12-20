import { describe, expect, it, vi } from "vitest";
// prettier-ignore
// @ts-expect-error - .mjs utility ships without type declarations
import { parseArgs, readReleasePayments, resolveHeldSignup } from "../../scripts/billing/resolve-held-signup.mjs";

// QA-P13-02. Release ends a held, paid purchase in Hone. 0424 and HON-87-SANDBOX say it runs only after the
// subscription is cancelled and refunded at Stripe, so the script must prove both before it calls the release.

const ATTEMPT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const release = { attempt: ATTEMPT, action: "release", studio: null, actor: "ops", subscription: undefined };
const evidence = [{ invoice: "in_held", payment: "inpay_held", intent: "pi_held", charge: "ch_held", currency: "usd", collected: 4900, refunds: [{ id: "re_held", amount: 4900 }] }];

function sub(over: Record<string, unknown> = {}) {
  return {
    id: "sub_held", status: "canceled", customer: "cus_held", livemode: false, cancel_at: null, cancel_at_period_end: false,
    metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER }, items: [{ current_period_end: null }], ...over,
  };
}

function deps(current: ReturnType<typeof sub> | null) {
  return {
    live: false,
    resolve: vi.fn(async () => "released"),
    retrieveSubscription: vi.fn(async () => current),
    findSubscription: vi.fn(async () => (current ? [current] : [])),
    readReleasePayments: vi.fn(async () => evidence),
    recordCancellation: vi.fn(async () => true),
    recordSchedule: vi.fn(async () => true),
    now: () => "2026-12-13T12:00:00.000Z",
  };
}

describe("QA-P13-02: release only after the held subscription is cancelled and refunded at Stripe", () => {
  it.each([
    ["active", sub({ status: "active" })],
    ["past_due", sub({ status: "past_due" })],
    ["only scheduled to cancel at period end", sub({ status: "active", cancel_at_period_end: true })],
  ])("refuses release while the subscription is %s, and writes nothing", async (_case, current) => {
    const d = deps(current);
    expect(await resolveHeldSignup(release, d)).toMatchObject({ outcome: "subscription_not_canceled", exitCode: 1 });
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("refuses a stale canceled search result before release", async () => {
    const d = deps(sub({ status: "active" }));
    d.findSubscription.mockResolvedValue([sub()]);
    expect(await resolveHeldSignup(release, d)).toMatchObject({ outcome: "subscription_not_canceled" });
    expect(d.readReleasePayments).not.toHaveBeenCalled();
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("refuses release when Stripe's refund evidence is missing or short", async () => {
    const d = deps(sub());
    d.readReleasePayments.mockRejectedValueOnce(new Error("Collection is not fully refunded"));
    expect(await resolveHeldSignup(release, d)).toMatchObject({ outcome: "payment_not_refunded", exitCode: 1 });
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("refuses release when the attempt's subscription cannot be found or belongs to someone else", async () => {
    const none = deps(null);
    expect(await resolveHeldSignup(release, none)).toMatchObject({ outcome: "subscription_mismatch", exitCode: 2 });
    const foreign = deps(sub({ metadata: { hone_attempt_id: "99999999-9999-4999-8999-999999999999", hone_user_id: USER } }));
    expect(await resolveHeldSignup(release, foreign)).toMatchObject({ outcome: "subscription_mismatch", exitCode: 2 });
    expect(none.resolve).not.toHaveBeenCalled();
    expect(foreign.resolve).not.toHaveBeenCalled();
  });

  it("a release never targets one named subscription: a second, still-billing subscription of the attempt is not skipped", async () => {
    const d = deps(sub({ id: "sub_second" }));
    d.findSubscription.mockResolvedValue([sub({ id: "sub_held", status: "active" }), sub({ id: "sub_second" })]);
    const r = await resolveHeldSignup({ ...release, subscription: "sub_second" }, d);
    expect(d.resolve).not.toHaveBeenCalled();
    expect(r.exitCode).toBe(2);
  });

  it("the command line refuses --subscription for a release", () => {
    expect(() => parseArgs(["--attempt", ATTEMPT, "--action", "release", "--actor", "ops", "--subscription", "sub_second"]))
      .toThrow(/refused for release/);
  });

  it("with two subscriptions carrying the attempt, release refuses and writes nothing", async () => {
    const d = deps(sub());
    d.findSubscription.mockResolvedValue([sub(), sub({ id: "sub_second" })]);
    expect(await resolveHeldSignup(release, d)).toMatchObject({ outcome: "subscription_mismatch", exitCode: 2 });
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("releases once the subscription is cancelled and every collection is refunded", async () => {
    const d = deps(sub());
    const r = await resolveHeldSignup(release, d);
    expect(d.readReleasePayments).toHaveBeenCalledWith({ subscription: "sub_held", customer: "cus_held", live: false });
    expect(d.resolve).toHaveBeenCalledWith({ p_attempt: ATTEMPT, p_action: "release", p_studio: null, p_actor: "ops" });
    expect(r).toMatchObject({ outcome: "released", subscription: "sub_held", exitCode: 0 });
    expect(d.recordCancellation).not.toHaveBeenCalled();
    expect(d.recordSchedule).not.toHaveBeenCalled();
  });
});

const binding = { subscription: "sub_held", customer: "cus_held", live: false };

function provider() {
  const first = { id: "in_held", customer: binding.customer, currency: "usd", livemode: false, amount_paid: 4900,
    parent: { subscription_details: { subscription: binding.subscription } } };
  const second = { ...first, id: "in_other", amount_paid: 1000 };
  const payment = (id: string, invoice: string, collected: number) => ({
    id: `inpay_${id}`, invoice, currency: "usd", livemode: false, amount_paid: collected, status: "paid",
    payment: { type: "payment_intent", payment_intent: `pi_${id}` },
  });
  const firstPayment = payment("held", first.id, 4900);
  const secondPayment = payment("other", second.id, 1000);
  const page = (data: unknown[], has_more = false) => ({ data, has_more });
  const refund = (id: string, charge: string, intent: string, amount: number, status = "succeeded") =>
    ({ id: `re_${id}`, charge, payment_intent: intent, amount, status, currency: "usd" });
  const stripe = {
    invoices: { list: vi.fn(async (query: { starting_after?: string }) => query.starting_after
      ? page([second]) : page([first], true)) },
    invoicePayments: { list: vi.fn(async (query: { invoice?: string; payment?: { payment_intent: string } }) =>
      page([query.invoice === first.id || query.payment?.payment_intent === "pi_held" ? firstPayment : secondPayment])) },
    paymentIntents: { retrieve: vi.fn(async (id: string) => ({
      id, latest_charge: id === "pi_held" ? "ch_held" : "ch_other",
      status: "succeeded", customer: binding.customer, livemode: false, currency: "usd",
      amount_received: id === "pi_held" ? 4900 : 1000,
    })) },
    refunds: { list: vi.fn(async (query: { charge: string; starting_after?: string }) =>
      query.charge === "ch_other" ? page([refund("other", "ch_other", "pi_other", 1000)]) :
        query.starting_after ? page([refund("heldSecond", "ch_held", "pi_held", 2900)])
          : page([refund("heldFirst", "ch_held", "pi_held", 2000)], true)) },
  };
  return { stripe, first, firstPayment, secondPayment, page, refund };
}

describe("QA-P13-02: Stripe refund evidence for a release (read only)", () => {
  it("verifies every invoice and follows refund and invoice cursors", async () => {
    const { stripe } = provider();
    expect(await readReleasePayments(stripe, binding)).toMatchObject([
      { invoice: "in_held", collected: 4900, refunds: [{ id: "re_heldFirst", amount: 2000 }, { id: "re_heldSecond", amount: 2900 }] },
      { invoice: "in_other", collected: 1000, refunds: [{ id: "re_other", amount: 1000 }] },
    ]);
    expect(stripe.invoices.list).toHaveBeenLastCalledWith(expect.objectContaining({ starting_after: "in_held" }));
  });

  it.each(["pending", "requires_action", "failed", "canceled"])("does not count a %s refund", async (status) => {
    const { stripe, page, refund } = provider();
    const list = stripe.refunds.list.getMockImplementation()!;
    stripe.refunds.list.mockImplementation((q) => q.charge !== "ch_other" ? list(q)
      : Promise.resolve(page([refund("other", q.charge, "pi_other", 1000, status)])));
    await expect(readReleasePayments(stripe, binding)).rejects.toThrow("not fully refunded");
  });

  it("cannot offset a short refund on one invoice with a larger refund on another", async () => {
    const { stripe, page, refund } = provider();
    stripe.refunds.list.mockImplementation(async ({ charge }) => charge === "ch_held"
      ? page([refund("held", charge, "pi_held", 3900)]) : page([refund("other", charge, "pi_other", 2000)]));
    await expect(readReleasePayments(stripe, binding)).rejects.toThrow("not fully refunded");
  });

  it("refuses incomplete invoice payment pagination", async () => {
    const { stripe, firstPayment, page } = provider();
    stripe.invoicePayments.list.mockResolvedValueOnce(page([firstPayment], true));
    stripe.invoicePayments.list.mockResolvedValueOnce(page([firstPayment]));
    stripe.invoicePayments.list.mockResolvedValueOnce(page([], true));
    await expect(readReleasePayments(stripe, binding)).rejects.toThrow("Incomplete billing evidence");
  });

  it("refuses one payment attached to several invoices", async () => {
    const { stripe, firstPayment, secondPayment, page } = provider();
    stripe.invoicePayments.list.mockResolvedValueOnce(page([firstPayment]));
    stripe.invoicePayments.list.mockResolvedValueOnce(page([firstPayment, secondPayment]));
    await expect(readReleasePayments(stripe, binding)).rejects.toThrow("allocation is ambiguous");
  });

  it("refuses an invoice of another customer or subscription", async () => {
    const { stripe, first, page } = provider();
    stripe.invoices.list.mockResolvedValue(page([{ ...first, customer: "cus_other" }]));
    await expect(readReleasePayments(stripe, binding)).rejects.toThrow("could not be verified");
  });

  it("refuses when Stripe shows no collected payment at all", async () => {
    const { stripe, page } = provider();
    stripe.invoices.list.mockResolvedValue(page([]));
    await expect(readReleasePayments(stripe, binding)).rejects.toThrow("No collected payment");
  });
});
