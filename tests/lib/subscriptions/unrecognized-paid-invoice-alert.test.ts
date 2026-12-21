// QA-P13-03 (synthetic ids only). A collected Hone invoice whose price, currency or total does not match a current
// plan (for example a renewal paid at a price that has since been rotated) returned 200 with no record and no alert,
// so the buyer paid for nothing and the studio could stay locked. It must reach an operator, durably.

import { describe, expect, it, vi } from "vitest";
import { acceptBillingInvoice, type PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, subscription } from "./helpers/fake-billing-client";

const USER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";

function setup(over: Record<string, unknown> = {}, stored = true) {
  const sub = subscription(
    { id: "sub_a", customer: "cus_a", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" } },
    { id: SOLO_PRICE, unit_amount: 4900 },
  );
  const invoice = {
    id: "in_a", subscription: "sub_a", customer: "cus_a", reason: "subscription_cycle", status: "paid", currency: "usd",
    total: 4900, amountPaid: 4900, collected: 4900, live: false, price: "price_retiredSolo" as string | null, ...over,
  };
  const event: BillingEvent = {
    id: "evt_a", type: "invoice.paid", created: 1_800_000_000, livemode: false,
    object: { id: "in_a", mode: null, client_reference_id: null, subscription: "sub_a", metadata: {} },
  };
  const apply = vi.fn(async (_c: PaidInvoiceCommand) => "recorded");
  const report = vi.fn(async (_a: Record<string, unknown>) => stored);
  const client = { constructEvent: () => event, readInvoice: async () => invoice, retrieveSubscription: async () => sub };
  const run = () => acceptBillingInvoice("raw", "sig", client as never, ENV_ON, apply, { reportUnrecognized: report });
  return { apply, report, run };
}

describe("QA-P13-03: a collected invoice Hone does not recognise reaches an operator", () => {
  it.each([
    ["an unknown price", {}, "unrecognized_price"],
    ["another currency", { price: SOLO_PRICE, currency: "cad" }, "unrecognized_currency"],
    ["another total", { price: SOLO_PRICE, total: 5900, amountPaid: 5900, collected: 5900 }, "unrecognized_amount"],
  ])("a paid renewal at %s records one alert and applies nothing", async (_c, over, reason) => {
    const s = setup(over);
    expect(await s.run()).toBe(200);
    expect(s.apply).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalledTimes(1);
    expect(s.report.mock.calls[0][0]).toEqual({
      event: "paid_invoice_unrecognized_for_operator",
      stripeEventId: "evt_a",
      details: { attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a", reason },
    });
  });

  it("an alert that could not be stored answers 503, so Stripe retries", async () => {
    const s = setup({}, false);
    expect(await s.run()).toBe(503);
  });

  it("CONTROL: an unpaid invoice at an unknown price records nothing", async () => {
    const s = setup({ status: "open", amountPaid: 0, collected: 0 });
    expect(await s.run()).toBe(200);
    expect(s.report).not.toHaveBeenCalled();
  });

  it.each(["subscription_update", "manual"])("CONTROL: a paid %s invoice (not a first or renewal invoice) records nothing", async (reason) => {
    const s = setup({ reason, price: null, total: 1234, amountPaid: 1234, collected: 1234 });
    expect(await s.run()).toBe(200);
    expect(s.report).not.toHaveBeenCalled();
  });

  it("CONTROL: a recognised paid renewal is applied and records no alert", async () => {
    const s = setup({ price: SOLO_PRICE });
    expect(await s.run()).toBe(200);
    expect(s.apply).toHaveBeenCalledTimes(1);
    expect(s.report).not.toHaveBeenCalled();
  });
});
