// HON-87 gap map (#1878): acceptBillingInvoice is the only path from a Stripe
// invoice to a studio, and until now it ran only inside the DB suite, where
// the invoice was always USD and the right amount. These tests pin, without a
// database, which invoices may reach the provisioning command and with what
// plan, owner and attempt. A refusal is asserted as "the command was never
// called", which is the property: no command, no studio.

import { describe, expect, it, vi } from "vitest";
import {
  acceptBillingInvoice,
  type PaidInvoiceCommand,
} from "@/lib/subscriptions/paid-signup";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import {
  ENV_ON,
  SOLO_PRICE,
  STUDIO_PRICE,
  subscription,
} from "./helpers/fake-billing-client";

const USER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const AMOUNT = { solo: 4900, studio: 9900 } as const;
const PRICE = { solo: SOLO_PRICE, studio: STUDIO_PRICE } as const;

type Plan = keyof typeof AMOUNT;

function setup(plan: Plan = "solo") {
  const sub = subscription(
    {
      id: "sub_a",
      customer: "cus_a",
      metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: plan },
    },
    { id: PRICE[plan], unit_amount: AMOUNT[plan] },
  );
  const invoice = {
    id: "in_a",
    subscription: "sub_a",
    customer: "cus_a",
    reason: "subscription_create",
    status: "paid",
    currency: "usd",
    total: AMOUNT[plan] as number,
    amountPaid: AMOUNT[plan] as number,
    collected: AMOUNT[plan] as number,
    live: false,
    price: PRICE[plan] as string | null,
  };
  const event: BillingEvent & { account?: string } = {
    id: "evt_a",
    type: "invoice.paid",
    created: 1_800_000_000,
    livemode: false,
    object: {
      id: "in_a",
      mode: null,
      client_reference_id: null,
      subscription: "sub_a",
      metadata: {},
    },
  };
  const apply = vi.fn(async (command: PaidInvoiceCommand) => (command.p_event ? "provisioned" : "refused"));
  const client = {
    constructEvent: (raw: string, sig: string) => {
      if (raw !== "raw" || sig !== "sig") throw new Error("bad signature");
      return event;
    },
    readInvoice: async () => invoice,
    retrieveSubscription: async () => sub,
  };
  const run = () =>
    acceptBillingInvoice("raw", "sig", client as never, ENV_ON, apply);
  return { sub, invoice, event, apply, run };
}

describe("acceptBillingInvoice: which first invoice may provision a studio", () => {
  it.each(["solo", "studio"] as const)(
    "a collected USD %s invoice sends ONE provisioning command for that plan, owner and attempt",
    async (plan) => {
      const s = setup(plan);
      expect(await s.run()).toBe(200);
      expect(s.apply).toHaveBeenCalledTimes(1);
      expect(s.apply.mock.calls[0][0]).toEqual({
        p_event: "evt_a",
        p_attempt: ATTEMPT,
        p_user: USER,
        p_plan: plan,
        p_customer: "cus_a",
        p_subscription: "sub_a",
        p_invoice: "in_a",
        p_kind: "initial_paid",
        p_event_at: new Date(1_800_000_000 * 1000).toISOString(),
      });
    },
  );

  it.each(["cad", "eur", "USD", ""])(
    "an invoice in %j provisions nothing, whatever the amount",
    async (currency) => {
      const s = setup("solo");
      s.invoice.currency = currency;
      expect(await s.run()).toBe(200);
      expect(s.apply).not.toHaveBeenCalled();
    },
  );

  it("an invoice whose total is not the plan's price provisions nothing", async () => {
    const s = setup("studio");
    s.invoice.total = AMOUNT.solo;
    s.invoice.amountPaid = AMOUNT.solo;
    s.invoice.collected = AMOUNT.solo;
    await s.run();
    expect(s.apply).not.toHaveBeenCalled();
  });

  it("an unknown price provisions nothing", async () => {
    const s = setup("solo");
    s.invoice.price = "price_someOtherProduct1";
    await s.run();
    expect(s.apply).not.toHaveBeenCalled();
  });

  it("a live-mode invoice or event provisions nothing (test and live accounts stay separate)", async () => {
    const a = setup();
    a.invoice.live = true;
    await a.run();
    expect(a.apply).not.toHaveBeenCalled();
    const b = setup();
    b.event.livemode = true;
    await b.run();
    expect(b.apply).not.toHaveBeenCalled();
  });

  it("an event from another Stripe account provisions nothing", async () => {
    const s = setup();
    s.event.account = "acct_someoneElse";
    await s.run();
    expect(s.apply).not.toHaveBeenCalled();
  });

  it("a bad signature is a 400 and provisions nothing", async () => {
    const s = setup();
    expect(
      await acceptBillingInvoice("raw", "forged", { ...s, constructEvent: () => { throw new Error("x"); } } as never, ENV_ON, s.apply),
    ).toBe(400);
    expect(s.apply).not.toHaveBeenCalled();
  });

  it("an invoice the customer has not paid in full provisions nothing", async () => {
    const s = setup();
    s.invoice.collected = 0;
    await s.run();
    expect(s.apply).not.toHaveBeenCalled();
  });

  it("an invoice whose customer differs from the subscription's provisions nothing", async () => {
    const s = setup();
    s.invoice.customer = "cus_other";
    await s.run();
    expect(s.apply).not.toHaveBeenCalled();
  });
});

// Sam (6 Dec, #1878, 0430): a cancellation scheduled or undone in Stripe itself (or confirmed by Stripe after Hone asked) is
// mirrored from customer.subscription.updated. The subscription is REFETCHED, so the state recorded is Stripe's current one,
// stamped with the event's own time; the database keeps only the newest.
describe("acceptBillingInvoice: customer.subscription.updated mirrors the cancellation schedule", () => {
  function updated(over: Partial<ReturnType<typeof subscription>> = {}) {
    const s = setup("studio");
    Object.assign(s.sub, { cancel_at: 1_801_000_000, cancel_at_period_end: true }, over);
    s.event.type = "customer.subscription.updated";
    s.event.object.id = "sub_a";
    const record = vi.fn(async () => undefined);
    const run = () => acceptBillingInvoice("raw", "sig", { constructEvent: () => s.event, readInvoice: async () => s.invoice,
      retrieveSubscription: async () => s.sub } as never, ENV_ON, s.apply, undefined, record);
    return { ...s, record, run };
  }

  it("records the scheduled end date with the event's time, and provisions nothing", async () => {
    const u = updated();
    expect(await u.run()).toBe(200);
    expect(u.record).toHaveBeenCalledWith({
      p_subscription: "sub_a", p_customer: "cus_a", p_attempt: ATTEMPT, p_user: USER,
      p_cancel_at: new Date(1_801_000_000 * 1000).toISOString(),
      p_event_at: new Date(1_800_000_000 * 1000).toISOString(),
    });
    expect(u.apply).not.toHaveBeenCalled();
  });

  it("a period-end flag without a date uses the item's period end; an undo records no date", async () => {
    const flag = updated({ cancel_at: null, cancel_at_period_end: true });
    await flag.run();
    expect(flag.record).toHaveBeenCalledWith(expect.objectContaining({ p_cancel_at: new Date(2_000_000_000 * 1000).toISOString() }));
    const undone = updated({ cancel_at: null, cancel_at_period_end: false });
    await undone.run();
    expect(undone.record).toHaveBeenCalledWith(expect.objectContaining({ p_cancel_at: null }));
  });

  it("records nothing for a live, ended, foreign or unbound subscription", async () => {
    for (const over of [{ livemode: true }, { status: "canceled" }, { id: "sub_other" },
      { metadata: { hone_plan: "studio" } as Record<string, string> }]) {
      const u = updated(over);
      expect(await u.run()).toBe(200);
      expect(u.record).not.toHaveBeenCalled();
    }
  });
});
