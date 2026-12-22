// PD-P10-02 / QA-P10-03 (Sam, 17 Dec 2026), synthetic ids, faked Stripe. The webhook does not receive invoice.voided,
// so a paid renewal (and a late failure) re-reads the attempt's owed invoices at Stripe and records the voided ones.
// The database decides whether a void may count (0526: only once a later renewal is paid); these tests pin what the
// application asks it, for in-order, duplicate, delayed and out-of-order deliveries.

import { describe, expect, it, vi } from "vitest";
import { acceptBillingInvoice, type PaidInvoiceCommand } from "@/lib/subscriptions/paid-signup";
import { reconcileVoidedRenewals, type RenewalVoidDeps } from "@/lib/subscriptions/renewal-voids";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, subscription } from "./helpers/fake-billing-client";

const USER = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const scope = { live: false, attempt: ATTEMPT, subscription: "sub_a", customer: "cus_a", eventId: "evt_b" };
const JAN = 1_790_000_000;
const FEB = JAN + 31 * 86_400;
const MAR = FEB + 28 * 86_400;

type StripeInvoice = { id: string; live: boolean; status: string; customer: string; subscription: string; reason: string; created: number };
const stripeInvoice = (id: string, status: string, created: number, over: Partial<StripeInvoice> = {}): StripeInvoice =>
  ({ id, live: false, status, customer: "cus_a", subscription: "sub_a", reason: "subscription_cycle", created, ...over });
type Row = { invoice_id: string; paid: boolean };
const owed = (id: string): Row => ({ invoice_id: id, paid: false });
const paid = (id: string): Row => ({ invoice_id: id, paid: true });

function deps(rows: Row[], atStripe: Record<string, StripeInvoice>, recorded = "voided", stored = true, writtenOff = "recorded") {
  return {
    readRenewals: vi.fn(async (_attempt: string) => rows),
    readInvoice: vi.fn(async (id: string) => atStripe[id]),
    recordVoided: vi.fn(async (_c: Record<string, unknown>) => recorded),
    recordWrittenOff: vi.fn(async (_c: Record<string, unknown>) => writtenOff),
    alert: vi.fn(async (_a: Record<string, unknown>) => stored),
  } satisfies RenewalVoidDeps;
}

describe("PD-P10-02: reconciling owed renewal invoices with Stripe", () => {
  it("records a void only against a paid renewal Stripe created after the voided invoice, and names it", async () => {
    const d = deps([owed("in_a"), paid("in_b")], { in_a: stripeInvoice("in_a", "void", JAN), in_b: stripeInvoice("in_b", "paid", FEB) });
    await reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d);
    expect(d.readRenewals).toHaveBeenCalledWith(ATTEMPT);
    expect(d.recordVoided).toHaveBeenCalledWith({ p_attempt: ATTEMPT, p_invoice: "in_a", p_paid_invoice: "in_b", p_event: "evt_b" });
    expect(d.alert).not.toHaveBeenCalled();
  });

  it("REDELIVERY: an older paid renewal delivered late never records a void of the newer, current renewal", async () => {
    const d = deps([paid("in_old"), owed("in_current")], {
      in_old: stripeInvoice("in_old", "paid", JAN), in_current: stripeInvoice("in_current", "void", FEB),
    });
    await reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d);
    expect(d.recordVoided).not.toHaveBeenCalled();
  });

  it("uses the newest qualifying paid renewal when several are paid", async () => {
    const d = deps([paid("in_old"), owed("in_a"), paid("in_new")], {
      in_old: stripeInvoice("in_old", "paid", JAN), in_a: stripeInvoice("in_a", "void", FEB), in_new: stripeInvoice("in_new", "paid", MAR),
    });
    await reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d);
    expect(d.recordVoided).toHaveBeenCalledWith(expect.objectContaining({ p_invoice: "in_a", p_paid_invoice: "in_new" }));
  });

  it("does not count a renewal Hone has as paid unless Stripe also shows it paid, for this customer and subscription", async () => {
    for (const later of [
      stripeInvoice("in_b", "open", FEB), stripeInvoice("in_b", "paid", FEB, { subscription: "sub_other" }),
      stripeInvoice("in_b", "paid", FEB, { customer: "cus_other" }), stripeInvoice("in_b", "paid", FEB, { live: true }),
    ]) {
      const d = deps([owed("in_a"), paid("in_b")], { in_a: stripeInvoice("in_a", "void", JAN), in_b: later });
      await reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d);
      expect(d.recordVoided).not.toHaveBeenCalled();
    }
  });

  it.each(["already_voided", "refused", "not_found"])(
    "accepts the database's %s answer without failing the delivery", async (answer) => {
      const d = deps([owed("in_a"), paid("in_b")], { in_a: stripeInvoice("in_a", "void", JAN), in_b: stripeInvoice("in_b", "paid", FEB) }, answer);
      await expect(reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d)).resolves.toBeUndefined();
    });

  it("leaves open and draft invoices owed and records nothing", async () => {
    const d = deps([owed("in_a"), owed("in_b")], { in_a: stripeInvoice("in_a", "open", JAN), in_b: stripeInvoice("in_b", "draft", FEB) });
    await reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d);
    expect(d.recordVoided).not.toHaveBeenCalled();
    expect(d.recordWrittenOff).not.toHaveBeenCalled();
  });

  it("never treats an uncollectible (written-off) invoice as settled: it records the fact for the owner's wording and alerts once", async () => {
    const d = deps([owed("in_a"), paid("in_b")], { in_a: stripeInvoice("in_a", "uncollectible", JAN), in_b: stripeInvoice("in_b", "paid", FEB) });
    await reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d);
    expect(d.recordVoided).not.toHaveBeenCalled();
    expect(d.recordWrittenOff).toHaveBeenCalledWith({ p_attempt: ATTEMPT, p_invoice: "in_a" });
    expect(d.alert).toHaveBeenCalledTimes(1);
    expect(d.alert.mock.calls[0][0]).toEqual({
      event: "renewal_written_off_still_locked", stripeEventId: "evt_b",
      details: { attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a" },
    });
  });

  it("does not repeat the written-off alert when asked not to (a duplicate delivery or a failure)", async () => {
    const d = deps([owed("in_a")], { in_a: stripeInvoice("in_a", "uncollectible", JAN) });
    await reconcileVoidedRenewals({ ...scope, alertWrittenOff: false }, d);
    expect(d.recordWrittenOff).toHaveBeenCalledTimes(1);
    expect(d.alert).not.toHaveBeenCalled();
  });

  it("fails the delivery when the written-off alert cannot be stored, so Stripe retries", async () => {
    const d = deps([owed("in_a")], { in_a: stripeInvoice("in_a", "uncollectible", JAN) }, "voided", false);
    await expect(reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d)).rejects.toThrow("billing_alert_unavailable");
  });

  it.each([
    ["another customer", { customer: "cus_other" }],
    ["another subscription", { subscription: "sub_other" }],
    ["live mode", { live: true }],
    ["not a renewal", { reason: "manual" }],
    ["another id", { id: "in_other" }],
  ])("ignores a void Stripe answers for %s", async (_c, over) => {
    const d = deps([owed("in_a"), paid("in_b")], { in_a: stripeInvoice("in_a", "void", JAN, over), in_b: stripeInvoice("in_b", "paid", FEB) });
    await reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d);
    expect(d.recordVoided).not.toHaveBeenCalled();
  });

  it("a Stripe read error fails the delivery, so Stripe retries", async () => {
    const d = deps([owed("in_a")], {});
    d.readInvoice.mockRejectedValueOnce(new Error("stripe down"));
    await expect(reconcileVoidedRenewals({ ...scope, alertWrittenOff: true }, d)).rejects.toThrow("stripe down");
    expect(d.recordVoided).not.toHaveBeenCalled();
  });
});

function webhook(kind: "invoice.paid" | "invoice.payment_failed", result: string) {
  const sub = subscription(
    { id: "sub_a", customer: "cus_a", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" } },
    { id: SOLO_PRICE, unit_amount: 4900 },
  );
  const paid = kind === "invoice.paid";
  const invoice = {
    id: "in_b", subscription: "sub_a", customer: "cus_a", reason: "subscription_cycle", status: paid ? "paid" : "open",
    currency: "usd", total: 4900, amountPaid: paid ? 4900 : 0, collected: paid ? 4900 : 0, live: false, price: SOLO_PRICE,
  };
  const event: BillingEvent = {
    id: "evt_b", type: kind, created: 1_800_000_000, livemode: false,
    object: { id: "in_b", mode: null, client_reference_id: null, subscription: "sub_a", metadata: {} },
  };
  const apply = vi.fn(async (_c: PaidInvoiceCommand) => result);
  const reconcile = vi.fn(async (_i: Record<string, unknown>) => undefined);
  const client = { constructEvent: () => event, readInvoice: async () => invoice, retrieveSubscription: async () => sub };
  const run = () => acceptBillingInvoice("raw", "sig", client as never, ENV_ON, apply, { reconcileVoids: reconcile });
  return { apply, reconcile, run };
}

describe("PD-P10-02: which deliveries reconcile voided renewals", () => {
  it("a recorded paid renewal reconciles, and may raise the written-off alert", async () => {
    const w = webhook("invoice.paid", "recorded");
    expect(await w.run()).toBe(200);
    expect(w.reconcile).toHaveBeenCalledWith({
      live: false, attempt: ATTEMPT, subscription: "sub_a", customer: "cus_a", eventId: "evt_b", alertWrittenOff: true,
    });
  });

  it("a DUPLICATE paid renewal reconciles again (a crash after apply is repaired by the retry) but alerts no more", async () => {
    const w = webhook("invoice.paid", "duplicate");
    expect(await w.run()).toBe(200);
    expect(w.reconcile).toHaveBeenCalledWith(expect.objectContaining({ alertWrittenOff: false }));
  });

  it("a LATE or out-of-order failure reconciles too, so an invoice already voided behind a paid renewal never locks", async () => {
    const w = webhook("invoice.payment_failed", "recorded");
    expect(await w.run()).toBe(200);
    expect(w.reconcile).toHaveBeenCalledWith(expect.objectContaining({ alertWrittenOff: false }));
  });

  it.each(["refused", "retry_after_initial"])("an apply answer of %s reconciles nothing", async (result) => {
    const w = webhook("invoice.paid", result);
    await w.run();
    expect(w.reconcile).not.toHaveBeenCalled();
  });

  it("a reconcile failure fails the delivery", async () => {
    const w = webhook("invoice.paid", "recorded");
    w.reconcile.mockRejectedValueOnce(new Error("stripe down"));
    await expect(w.run()).rejects.toThrow("stripe down");
  });
});

it.each([[true, true, 1], [true, false, 0], [false, true, 0]] as const)("reconciles only matching renewal modes %s, %s", async (owedLive, paidLive, count) => {
  const d = deps([owed("in_a"), paid("in_b")], {
    in_a: stripeInvoice("in_a", "void", JAN, { live: owedLive }),
    in_b: stripeInvoice("in_b", "paid", FEB, { live: paidLive }),
  });
  await reconcileVoidedRenewals({ ...scope, live: true, alertWrittenOff: true }, d);
  expect(d.recordVoided).toHaveBeenCalledTimes(count);
});
