import { describe, expect, it, vi } from "vitest";
// @ts-expect-error - .mjs utility ships without type declarations
import { parseArgs, run } from "../../scripts/test-subscription.mjs";

// The commands that move one marked test purchase through a renewal, a failed payment and its recovery. Stripe is made up here.
const NOW = 1_800_000_000;
const RENEWS = NOW + 31 * 86_400;
const DAY = 86_400;

function stripe(over: { customer?: object; sub?: object; clock?: object } = {}) {
  const calls: unknown[][] = [];
  const note = (name: string, answer: object) => vi.fn(async (...args: unknown[]) => { calls.push([name, ...args]); return answer; });
  const clock = { id: "clock_1", status: "ready", frozen_time: NOW, ...over.clock };
  const fake = {
    subscriptions: {
      retrieve: vi.fn(async () => ({
        id: "sub_1", livemode: false, status: "active", cancel_at_period_end: false, cancel_at: null, latest_invoice: { id: "in_1", status: "paid" },
        items: { data: [{ current_period_end: RENEWS }] },
        customer: { id: "cus_1", livemode: false, metadata: { hone_test_customer: "1" }, test_clock: "clock_1", ...over.customer }, ...over.sub,
      })),
      update: note("sub", {}),
    },
    customers: { update: note("customer", {}) },
    paymentMethods: { attach: note("attach", { id: "pm_new" }) },
    invoices: { pay: note("pay", { status: "paid" }) },
    testHelpers: { testClocks: { retrieve: vi.fn(async () => clock), advance: note("advance", {}) } },
  };
  return { fake, calls };
}

async function go(step: string, over: Parameters<typeof stripe>[0] = {}, apply = true) {
  const { fake, calls } = stripe(over);
  const said: string[] = [];
  const code = await run([step, "--subscription", "sub_1", ...(apply ? ["--apply"] : [])], {}, (line: string) => said.push(line), () => fake);
  return { code, calls, said: said.join("\n") };
}

describe("one marked test subscription", () => {
  it.each(["show", "renewal-notice", "renew", "fail-renewal"])("%s changes nothing without --apply", async (step) => {
    const { code, calls } = await go(step, {}, false);
    expect([code, calls]).toEqual([0, []]);
  });

  it("the notice comes at 7 days, a renewal two hours after its moment", async () => {
    expect((await go("renewal-notice")).calls).toEqual([["advance", "clock_1", { frozen_time: RENEWS - 7 * DAY + 3600 }]]);
    expect((await go("renew")).calls).toEqual([["advance", "clock_1", { frozen_time: RENEWS + 7200 }]]);
  });

  it("a failed renewal uses Stripe's declining test card, first on the subscription, then the clock", async () => {
    expect((await go("fail-renewal")).calls).toEqual([
      ["attach", "pm_card_chargeCustomerFail", { customer: "cus_1" }],
      ["customer", "cus_1", { invoice_settings: { default_payment_method: "pm_new" } }],
      ["sub", "sub_1", { default_payment_method: "pm_new" }],
      ["advance", "clock_1", { frozen_time: RENEWS + 7200 }],
    ]);
  });

  it("a recovery puts in a good card and pays the open invoice, and needs one", async () => {
    const { calls } = await go("recover", { sub: { status: "past_due", latest_invoice: { id: "in_2", status: "open" } } });
    expect([calls[0], calls.at(-1)]).toEqual([["attach", "pm_card_visa", { customer: "cus_1" }], ["pay", "in_2"]]);
    expect((await go("recover")).code).toBe(2);
  });

  it("the end of the paid time needs a cancellation that is planned", async () => {
    expect((await go("end", { sub: { cancel_at_period_end: true } })).calls).toEqual([["advance", "clock_1", { frozen_time: RENEWS + 7200 }]]);
    expect(await go("end")).toMatchObject({ code: 2, calls: [] });
  });

  it.each([
    ["a customer without the mark", { customer: { metadata: {} } }],
    ["a customer without a clock", { customer: { test_clock: null } }],
    ["a live subscription", { sub: { livemode: true } }],
    ["a live customer", { customer: { livemode: true } }],
    ["a clock that still moves", { clock: { status: "advancing" } }],
    ["a subscription that ends", { sub: { cancel_at_period_end: true } }],
  ])("refuses %s", async (_name, over) => {
    const { code, calls, said } = await go("renew", over);
    expect([code, calls]).toEqual([2, []]);
    expect(said).toContain("REFUSED");
  });

  it("refuses a live key before it asks Stripe anything, and never prints it", async () => {
    const said: string[] = [];
    expect(await run(["show", "--subscription", "sub_1"], { HONE_BILLING_STRIPE_SECRET_KEY: "sk_" + "live_x" }, (line: string) => said.push(line))).toBe(2);
    expect(said.join()).not.toContain("live_x");
  });

  it("refuses unknown input", () => {
    for (const argv of [[], ["delete"], ["renew"], ["renew", "--subscription", "in_1"], ["renew", "--subscription", "sub_1", "--force"]])
      expect(() => parseArgs(argv)).toThrow();
  });
});
