// A collected Hone invoice whose price, currency or total does not match a current
// plan (for example a renewal paid at a price that has since been rotated) returned 200 with no record and no alert,
// so the buyer paid for nothing and the studio could stay locked. It must reach an operator, durably.

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { acceptBillingInvoice, type PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, subscription, untaxed } from "./helpers/fake-billing-client";

const USER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";

function setup(over: Record<string, unknown> = {}, stored = true) {
  const sub = subscription(
    { id: "sub_a", customer: "cus_a", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" } },
    { id: SOLO_PRICE, unit_amount: 4900 },
  );
  const invoice = {
    id: "in_a", subscription: "sub_a", customer: "cus_a", reason: "subscription_cycle", status: "paid", currency: "usd",
    ...untaxed(), live: false, price: "price_retiredSolo" as string | null, ...over,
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

describe("a collected invoice Hone does not recognise reaches an operator", () => {
  it.each([
    ["an unknown price", {}, "unrecognized_price"],
    ["another currency", { price: SOLO_PRICE, currency: "cad" }, "unrecognized_currency"],
    ["another base amount", { price: SOLO_PRICE, ...untaxed(5900) }, "unrecognized_amount"],
    ["a total its parts do not add up to", { price: SOLO_PRICE, total: 5900, amountPaid: 5900, collected: 5900 }, "unrecognized_total"],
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

describe("what the operator is told to do is possible", () => {
  const route = readFileSync("app/api/billing/webhook/route.ts", "utf8");
  it("every program a billing alert names exists", () => {
    expect((route.match(/scripts\/[\w./-]+\.\w+/g) ?? []).filter((path) => !existsSync(path))).toEqual([]);
  });
  it("a refused payment is put right by correcting Hone's setting and sending the event again, or by a refund", () => {
    expect(/paid_invoice_unrecognized_for_operator:\s*"([^"]+)"/.exec(route)![1]).toMatch(/correct it\. Then open the invoice\.paid event in Stripe within 15 days and press Resend.*cancel the subscription and refund the payment/);
  });
});
