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
    tax: 0,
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
  const apply = vi.fn(async (command: PaidInvoiceCommand): Promise<"provisioned" | "refused" | "held"> => (command.p_event ? "provisioned" : "refused"));
  const client = {
    constructEvent: (raw: string, sig: string) => {
      if (raw !== "raw" || sig !== "sig") throw new Error("bad signature");
      return event;
    },
    readInvoice: async () => invoice,
    retrieveSubscription: async () => sub,
  };
  const run = (env: Readonly<Record<string, string | undefined>> = ENV_ON) =>
    acceptBillingInvoice("raw", "sig", client as never, env, apply);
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
    const record = vi.fn(async () => true);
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

// Codex P2 4822425922 (#1878): a cancellation scheduled at Stripe before the first invoice provisions the studio (a late
// webhook, or a purchase held for the operator) reaches customer.subscription.updated while the purchase is not yet paid,
// so the mirror cannot match it. Provisioning must therefore copy the schedule itself, read from Stripe AFTER the
// provisioning command, or Hone shows Active with no notice and no Undo while Stripe ends the subscription.
describe("acceptBillingInvoice: the first invoice carries a schedule set before provisioning", () => {
  function provisioning(after: { cancel_at: number | null; cancel_at_period_end: boolean }) {
    const s = setup("solo");
    const reads: string[] = [];
    const record = vi.fn(async () => true);
    const run = () => acceptBillingInvoice("raw", "sig", {
      constructEvent: () => s.event,
      readInvoice: async () => s.invoice,
      retrieveSubscription: async () => {
        reads.push(s.apply.mock.calls.length === 0 ? "before" : "after");
        return s.apply.mock.calls.length === 0 ? s.sub : { ...s.sub, ...after };
      },
    } as never, ENV_ON, s.apply, undefined, record);
    return { ...s, record, reads, run };
  }

  it("records Stripe's schedule, read after the provisioning command, with the invoice event's time", async () => {
    const p = provisioning({ cancel_at: 1_801_000_000, cancel_at_period_end: true });
    expect(await p.run()).toBe(200);
    expect(p.apply).toHaveBeenCalledTimes(1);
    expect(p.reads).toEqual(["before", "after"]);
    expect(p.record).toHaveBeenCalledTimes(1);
    expect(p.record).toHaveBeenCalledWith({
      p_subscription: "sub_a", p_customer: "cus_a", p_attempt: ATTEMPT, p_user: USER,
      p_cancel_at: new Date(1_801_000_000 * 1000).toISOString(),
      p_event_at: new Date(1_800_000_000 * 1000).toISOString(),
    });
    expect(p.apply.mock.invocationCallOrder[0]).toBeLessThan(p.record.mock.invocationCallOrder[0]);
  });

  it("a period-end flag without a date records the item's period end; no schedule records none", async () => {
    const flag = provisioning({ cancel_at: null, cancel_at_period_end: true });
    await flag.run();
    expect(flag.record).toHaveBeenCalledWith(expect.objectContaining({ p_cancel_at: new Date(2_000_000_000 * 1000).toISOString() }));
    const none = provisioning({ cancel_at: null, cancel_at_period_end: false });
    await none.run();
    expect(none.record).toHaveBeenCalledWith(expect.objectContaining({ p_cancel_at: null }));
  });

  it("a schedule the store cannot write fails the delivery, so Stripe redelivers the invoice", async () => {
    const p = provisioning({ cancel_at: 1_801_000_000, cancel_at_period_end: true });
    p.record.mockRejectedValueOnce(new Error("billing_store_unavailable"));
    await expect(p.run()).rejects.toThrow("billing_store_unavailable");
  });

  it("a renewal invoice copies no schedule", async () => {
    const p = provisioning({ cancel_at: 1_801_000_000, cancel_at_period_end: true });
    p.invoice.reason = "subscription_cycle";
    expect(await p.run()).toBe(200);
    expect(p.apply.mock.calls[0][0].p_kind).toBe("renewal_paid");
    expect(p.record).not.toHaveBeenCalled();
  });

  it("an update that matches no paid purchase is acknowledged but leaves a reconciliation marker", async () => {
    const s = setup("studio");
    Object.assign(s.sub, { cancel_at: 1_801_000_000, cancel_at_period_end: true });
    s.event.type = "customer.subscription.updated";
    s.event.object.id = "sub_a";
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const record = vi.fn(async () => false);
    const status = await acceptBillingInvoice("raw", "sig", { constructEvent: () => s.event, readInvoice: async () => s.invoice,
      retrieveSubscription: async () => s.sub } as never, ENV_ON, s.apply, undefined, record);
    expect(status).toBe(200);
    const logged = errors.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(logged).toEqual([expect.objectContaining({ event: "billing_cancel_schedule_unmatched", attempt_id: ATTEMPT, subscription_id: "sub_a" })]);
    errors.mockRestore();
  });
});
describe("acceptBillingInvoice: a subscription Stripe cancels while the first invoice is provisioning", () => {
  function interleaved(after: { status: string }) {
    const s = setup("solo");
    const schedule = vi.fn(async () => true);
    const cancel = vi.fn(async () => true);
    const run = () => acceptBillingInvoice("raw", "sig", {
      constructEvent: () => s.event,
      readInvoice: async () => s.invoice,
      retrieveSubscription: async () => (s.apply.mock.calls.length === 0 ? s.sub : { ...s.sub, ...after }),
    } as never, ENV_ON, s.apply, cancel, schedule);
    return { ...s, schedule, cancel, run };
  }
  it("does not acknowledge an unrecorded cancellation on a held purchase", async () => {
    const p = interleaved({ status: "canceled" });
    p.apply.mockResolvedValueOnce("held");
    p.cancel.mockResolvedValueOnce(false);
    expect(await p.run()).toBe(503);
    expect(p.cancel).toHaveBeenCalledOnce();
  });

  it("the deletion arrives first and matches nothing (marker), then provisioning records the cancellation it reads back", async () => {
    const s = setup("solo");
    Object.assign(s.sub, { status: "canceled" });
    s.event.type = "customer.subscription.deleted";
    s.event.object.id = "sub_a";
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const early = vi.fn(async () => false);
    const status = await acceptBillingInvoice("raw", "sig", { constructEvent: () => s.event, readInvoice: async () => s.invoice,
      retrieveSubscription: async () => s.sub } as never, ENV_ON, s.apply, early);
    expect(status).toBe(200);
    expect(early).toHaveBeenCalledWith({ p_subscription: "sub_a", p_customer: "cus_a", p_attempt: ATTEMPT, p_user: USER });
    expect(errors.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      expect.objectContaining({ event: "billing_subscription_cancel_unmatched", attempt_id: ATTEMPT, subscription_id: "sub_a" }),
    ]);
    errors.mockRestore();
    const p = interleaved({ status: "canceled" });
    expect(await p.run()).toBe(200);
    expect(p.apply).toHaveBeenCalledTimes(1);
    expect(p.cancel).toHaveBeenCalledTimes(1);
    expect(p.cancel).toHaveBeenCalledWith({ p_subscription: "sub_a", p_customer: "cus_a", p_attempt: ATTEMPT, p_user: USER });
    expect(p.apply.mock.invocationCallOrder[0]).toBeLessThan(p.cancel.mock.invocationCallOrder[0]);
    expect(p.schedule).not.toHaveBeenCalled();
  });
  it("control: a subscription still active after provisioning records its schedule and no cancellation", async () => {
    const p = interleaved({ status: "active" });
    expect(await p.run()).toBe(200);
    expect(p.cancel).not.toHaveBeenCalled();
    expect(p.schedule).toHaveBeenCalledWith(expect.objectContaining({ p_subscription: "sub_a", p_cancel_at: null }));
  });
  it("already canceled before the first read: the paid purchase is still recorded, then its cancellation", async () => {
    const s = setup("solo");
    Object.assign(s.sub, { status: "canceled" });
    const schedule = vi.fn(async () => true);
    const cancel = vi.fn(async () => true);
    const status = await acceptBillingInvoice("raw", "sig", { constructEvent: () => s.event, readInvoice: async () => s.invoice,
      retrieveSubscription: async () => s.sub } as never, ENV_ON, s.apply, cancel, schedule);
    expect(status).toBe(200);
    expect(s.apply).toHaveBeenCalledTimes(1);
    expect(s.apply.mock.calls[0][0].p_kind).toBe("initial_paid");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith({ p_subscription: "sub_a", p_customer: "cus_a", p_attempt: ATTEMPT, p_user: USER });
    expect(s.apply.mock.invocationCallOrder[0]).toBeLessThan(cancel.mock.invocationCallOrder[0]);
    expect(schedule).not.toHaveBeenCalled();
  });
  it("control: an incomplete subscription's first invoice still provisions nothing", async () => {
    const s = setup("solo");
    Object.assign(s.sub, { status: "incomplete" });
    const cancel = vi.fn(async () => true);
    expect(await acceptBillingInvoice("raw", "sig", { constructEvent: () => s.event, readInvoice: async () => s.invoice,
      retrieveSubscription: async () => s.sub } as never, ENV_ON, s.apply, cancel)).toBe(200);
    expect(s.apply).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });
  it("a cancellation the store cannot write fails the delivery, so Stripe redelivers the invoice", async () => {
    const p = interleaved({ status: "canceled" });
    p.cancel.mockRejectedValueOnce(new Error("billing_store_unavailable"));
    await expect(p.run()).rejects.toThrow("billing_store_unavailable");
  });
  it("Codex P2: the redelivery after a failed cancellation record reaches apply-and-reconcile again and records the cancellation", async () => {
    const p = interleaved({ status: "canceled" });
    p.cancel.mockRejectedValueOnce(new Error("billing_store_unavailable"));
    await expect(p.run()).rejects.toThrow("billing_store_unavailable");
    expect(await p.run()).toBe(200);
    expect(p.apply).toHaveBeenCalledTimes(2);
    expect(p.apply.mock.calls[1][0].p_kind).toBe("initial_paid");
    expect(p.cancel).toHaveBeenCalledTimes(2);
    expect(p.cancel).toHaveBeenLastCalledWith({ p_subscription: "sub_a", p_customer: "cus_a", p_attempt: ATTEMPT, p_user: USER });
  });
});

// HON-89 (Sam, 7 Dec): Stripe Tax is a setting, HONE_BILLING_AUTOMATIC_TAX, off by default, and it decides only whether a NEW
// Checkout turns automatic tax on. An invoice is judged by its own subscription's automatic_tax, which Stripe keeps for the
// subscription's life: with it on, the invoice is accepted when its total less its tax is the plan price; with it off, only
// an invoice of exactly the plan price is. So flipping the setting never strands a subscription created under the other value.
describe("acceptBillingInvoice with Stripe Tax", () => {
  const TAX_ON = { ...ENV_ON, HONE_BILLING_AUTOMATIC_TAX: "true" };
  const TAX_OFF = { ...ENV_ON, HONE_BILLING_AUTOMATIC_TAX: "false" };
  const taxed = (plan: Plan, tax: number, subscriptionTaxed = true) => {
    const s = setup(plan);
    s.sub.automatic_tax = { enabled: subscriptionTaxed };
    s.invoice.total = AMOUNT[plan] + tax;
    s.invoice.amountPaid = AMOUNT[plan] + tax;
    s.invoice.collected = AMOUNT[plan] + tax;
    s.invoice.tax = tax;
    return s;
  };

  it.each([undefined, "true", "false", "1", "TRUE", "yes"])(
    "a subscription without automatic tax: a taxed invoice provisions nothing with the setting %j",
    async (value) => {
      const s = taxed("solo", 637, false);
      expect(await s.run(value === undefined ? ENV_ON : { ...ENV_ON, HONE_BILLING_AUTOMATIC_TAX: value })).toBe(200);
      expect(s.apply).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["solo", "on"],
    ["studio", "on"],
    ["solo", "off"],
    ["studio", "off"],
  ] as const)("a taxed %s subscription: the plan price plus its tax provisions with the setting %s", async (plan, setting) => {
    const s = taxed(plan, 1287);
    expect(await s.run(setting === "on" ? TAX_ON : TAX_OFF)).toBe(200);
    expect(s.apply).toHaveBeenCalledTimes(1);
  });

  it("signed up with the setting on, setting then turned off: a late first invoice and a renewal still apply", async () => {
    const first = taxed("solo", 637);
    await first.run(TAX_OFF);
    expect(first.apply).toHaveBeenCalledTimes(1);
    expect(first.apply.mock.calls[0][0].p_kind).toBe("initial_paid");

    const renewal = taxed("solo", 637);
    renewal.invoice.reason = "subscription_cycle";
    await renewal.run(TAX_OFF);
    expect(renewal.apply).toHaveBeenCalledTimes(1);
    expect(renewal.apply.mock.calls[0][0].p_kind).toBe("renewal_paid");

    const failed = taxed("solo", 637);
    failed.invoice.reason = "subscription_cycle";
    failed.invoice.status = "open";
    failed.invoice.amountPaid = 0;
    failed.invoice.collected = 0;
    failed.event.type = "invoice.payment_failed";
    await failed.run(TAX_OFF);
    expect(failed.apply.mock.calls[0][0].p_kind).toBe("renewal_failed");
  });

  it.each([
    ["off", ENV_ON],
    ["on", TAX_ON],
  ] as const)("a subscription without automatic tax: the plan price provisions and renews with the setting %s", async (_, env) => {
    const first = taxed("solo", 0, false);
    await first.run(env);
    expect(first.apply.mock.calls[0][0].p_kind).toBe("initial_paid");
    const renewal = taxed("solo", 0, false);
    renewal.invoice.reason = "subscription_cycle";
    await renewal.run(env);
    expect(renewal.apply.mock.calls[0][0].p_kind).toBe("renewal_paid");
  });

  it("a taxed subscription: an invoice with no tax at the plan price provisions (Stripe adds none where Hone is not registered)", async () => {
    const s = taxed("solo", 0);
    await s.run(TAX_OFF);
    expect(s.apply).toHaveBeenCalledTimes(1);
  });

  it("a taxed subscription: a negative tax never covers a short payment (total 4000, tax -900 on the US$49 plan)", async () => {
    const s = taxed("solo", 0);
    s.invoice.total = 4000;
    s.invoice.amountPaid = 4000;
    s.invoice.collected = 4000;
    s.invoice.tax = -900;
    expect(await s.run(TAX_ON)).toBe(200);
    expect(s.apply).not.toHaveBeenCalled();
  });

  it.each([0.5, Number.NaN, Number.POSITIVE_INFINITY])("a taxed subscription: a tax of %s provisions nothing", async (tax) => {
    const s = taxed("solo", tax);
    expect(await s.run(TAX_ON)).toBe(200);
    expect(s.apply).not.toHaveBeenCalled();
  });

  it("a taxed subscription: a total the tax does not explain provisions nothing", async () => {
    const wrong = taxed("solo", 500);
    wrong.invoice.tax = 400;
    await wrong.run(TAX_ON);
    expect(wrong.apply).not.toHaveBeenCalled();
  });
});
