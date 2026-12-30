import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InvoiceHistory } from "@/app/(app)/settings/subscription/invoice-history";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBillingInvoices, readBillingProfile, readPaymentRecovery } from "@/lib/subscriptions/billing-overview";

vi.mock("@/app/(app)/settings/subscription/actions", () => ({
  loadOlderInvoices: vi.fn(),
}));

const stripe = new Stripe("sk_test_local_fixture");
const customer = { id: "cus_1", livemode: false, invoice_settings: { default_payment_method: null },
  tax_ids: { data: [{ customer: "cus_1", livemode: false, value: "001234567", type: "us_ein" }] } };
const method = { type: "card", customer: "cus_1", livemode: false,
  card: { brand: "visa", last4: "4242", exp_month: 3, exp_year: 2030 } };
const sub = { id: "sub_1", customer: "cus_1", livemode: false, default_payment_method: method,
  status: "active", items: { data: [{ current_period_end: 1900000000 }] }, collection_method: "charge_automatically" };
const invoice = { id: "in_1", customer: "cus_1", livemode: false, parent: { subscription_details: { subscription: "sub_1" } },
  currency: "usd", total: 4900, total_taxes: [], pre_payment_credit_notes_amount: 0, post_payment_credit_notes_amount: 0, amount_remaining: 0, status: "paid", created: 1800000000, effective_at: null,
  invoice_pdf: "https://pay.stripe.com/invoice/demo/pdf", hosted_invoice_url: "https://invoice.stripe.com/i/demo" };

describe("owner billing overview", () => {
  beforeEach(() => {
    vi.spyOn(Object.getPrototypeOf(stripe.customers), "retrieve").mockResolvedValue(customer);
    vi.spyOn(Object.getPrototypeOf(stripe.subscriptions), "retrieve").mockResolvedValue(sub);
    vi.spyOn(Object.getPrototypeOf(stripe.invoices), "list").mockResolvedValue({ data: [invoice], has_more: false });
  });
  afterEach(() => vi.restoreAllMocks());
  const profile = () => readBillingProfile(stripe, customer.id, sub.id, false);
  it("returns only masked identifiers and the effective card and renewal", async () => {
    expect(await profile()).toEqual({ hasMethod: true, card: { brand: "visa", last4: "4242", expires: "03/2030" },
      ends: null, renews: 1900000000, taxIds: [{ type: "US EIN", last4: "4567" }], monthly: null });
    const getSub = vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve);
    getSub.mockResolvedValue({ ...sub, default_payment_method: null, default_source: "card_legacy", cancel_at_period_end: true });
    expect(await profile()).toMatchObject({ hasMethod: true, card: null, ends: 1900000000, renews: null });
    getSub.mockResolvedValue({ ...sub, default_payment_method: null, status: "past_due" });
    const getCustomer = vi.mocked(Object.getPrototypeOf(stripe.customers).retrieve);
    getCustomer.mockResolvedValue({ ...customer, invoice_settings: { default_payment_method: method } });
    expect(await profile()).toMatchObject({ card: { last4: "4242" }, renews: null });
  });
  it("says what the subscription really costs, and nothing when it has more than one item", async () => {
    const getSub = vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve);
    const item = { current_period_end: 1900000000, price: { unit_amount: 3900 } };
    getSub.mockResolvedValue({ ...sub, items: { data: [item] } });
    expect(await profile()).toMatchObject({ monthly: 3900 });
    getSub.mockResolvedValue({ ...sub, items: { data: [item, item] } });
    expect(await profile()).toMatchObject({ monthly: null });
  });
  it("rejects mismatched profile ownership or live data", async () => {
    const getSub = vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve);
    for (const patch of [{ customer: "cus_other" }, { livemode: true }, { default_payment_method: { ...method, customer: "cus_other" } }]) {
      getSub.mockResolvedValue({ ...sub, ...patch });
      await expect(profile()).rejects.toThrow("Unexpected");
    }
  });
  it("paginates through all invoices of the studio, also those before a restart, and exposes only finalized documents from Stripe", async () => {
    const list = vi.mocked(Object.getPrototypeOf(stripe.invoices).list);
    list.mockResolvedValue({ data: [invoice, { ...invoice, id: "in_2", status: "draft" },
      { ...invoice, id: "in_4", parent: null },
      { ...invoice, id: "in_3", status: "open", amount_remaining: 4900, invoice_pdf: "https://other.example/pdf", parent: { subscription_details: { subscription: "sub_ended" } } }], has_more: true });
    const page = await readBillingInvoices(stripe, customer.id, sub.id, false, "in_last");
    expect(list).toHaveBeenCalledWith({ customer: "cus_1", starting_after: "in_last", limit: 6, expand: ["data.payments"] });
    expect(page.rows.map(row => row.id)).toEqual(["in_1", "in_3"]);
    expect(page.rows[0]).toMatchObject({ pdf: invoice.invoice_pdf, total: 4900, tax: 0, credited: 0, former: false });
    expect(page.rows[1]).toMatchObject({ pdf: null, payable: true, former: true });
    expect(page.next).toBe("in_3");
    for (const patch of [{ livemode: true }, { customer: "cus_other" }]) {
      list.mockResolvedValue({ data: [{ ...invoice, ...patch }], has_more: false });
      await expect(readBillingInvoices(stripe, customer.id, sub.id, false)).rejects.toThrow();
    }
  });

  it.each(["truncated", "failed", "different intent", "different currency", "payment mismatch"] as const)(
    "keeps the previous paid invoice and cursor when its refund read is %s", async problem => {
      const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" },
        invoice: problem === "payment mismatch" ? "in_other" : invoice.id,
        amount_paid: 4900, status: "paid", currency: "usd", livemode: false };
      const list = vi.mocked(Object.getPrototypeOf(stripe.invoices).list);
      list.mockResolvedValue({ data: [{ ...invoice, amount_paid: 4900, payments: { data: [payment], has_more: false },
        parent: { subscription_details: { subscription: "sub_ended" } } }], has_more: true });
      const refunds = vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list");
      if (problem === "failed") refunds.mockRejectedValue(new Error("synthetic read failure"));
      else refunds.mockResolvedValue({ data: [{ amount: 4900, status: "succeeded",
        payment_intent: problem === "different intent" ? "pi_other" : "pi_1",
        currency: problem === "different currency" ? "cad" : "usd" }], has_more: problem === "truncated" });
      const initial = await readBillingInvoices(stripe, customer.id, sub.id, false, "in_recent");
      expect(refunds).toHaveBeenCalledTimes(problem === "payment mismatch" ? 0 : 1);
      expect(initial.next).toBe(invoice.id);
      expect(initial.rows).toHaveLength(1);
      expect(initial.rows[0]).toMatchObject({ id: invoice.id, status: "paid", former: true, total: 4900,
        amountPaid: 4900, refunded: null, pdf: invoice.invoice_pdf });
      const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
      expect(html).toContain("Refund status unavailable");
      expect(html).toContain("$49");
      expect(html).not.toContain(">Refunded<");
      expect(html).not.toContain("synthetic read failure");
    });

  it.each([[4900, "succeeded", 4900], [900, "succeeded", 900], [4900, "pending", 0], [4900, "failed", 0]] as const)(
    "displays only completed refunds (%i %s)", async (amount, status, expected) => {
      const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
        amount_paid: 4900, status: "paid", currency: "usd", livemode: false };
      vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
        amount_paid: 4900, payments: { data: [payment], has_more: false } }], has_more: false });
      const refunds = vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockResolvedValue({
        data: [{ amount, status, payment_intent: "pi_1", currency: "usd" }], has_more: false });
      const page = await readBillingInvoices(stripe, customer.id, sub.id, false);
      expect(refunds).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 100 });
      expect(page.rows[0]).toMatchObject({ status: "paid", refunded: expected, total: 4900 });
    });

  it.each([
    [3900, 3900, "Refunded"],
    [3900, 900, "Paid"],
    [5500, 4900, "Paid"],
    [5500, 5500, "Refunded"],
  ] as const)("compares a %i-cent payment with its %i-cent refund, preserving the invoice total", async (paid, amount, label) => {
    const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
      amount_paid: paid, status: "paid", currency: "usd", livemode: false };
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      amount_paid: paid, payments: { data: [payment], has_more: false } }], has_more: false });
    vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockResolvedValue({
      data: [{ amount, status: "succeeded", payment_intent: "pi_1", currency: "usd" }], has_more: false });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    expect(initial.rows[0]).toMatchObject({ status: "paid", refunded: amount, total: 4900 });
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain(">" + label + "<");
    expect(html).toContain(" refunded<");
    expect(html).toContain("$49");
  });

  it("passes on Stripe's own tax and credited amounts", async () => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice, total: 5537, total_taxes: [{ amount: 245 }, { amount: 392 }],
      pre_payment_credit_notes_amount: 100, post_payment_credit_notes_amount: 5437 }], has_more: false });
    expect((await readBillingInvoices(stripe, customer.id, sub.id, false)).rows[0]).toMatchObject({ total: 5537, tax: 637, credited: 5537 });
  });

  describe("the renewal invoice that failed", () => {
    const failed = { ...invoice, status: "open", amount_remaining: 4900, collection_method: "charge_automatically", next_payment_attempt: 1900000000 };
    const read = async (patch: Record<string, unknown> = {}) => {
      vi.spyOn(Object.getPrototypeOf(stripe.invoices), "retrieve").mockResolvedValue({ ...failed, ...patch });
      return readPaymentRecovery(stripe, "cus_1", "sub_1", "in_1", false);
    };
    it("passes on the amount left and Stripe's own next attempt, and never makes a date up", async () => {
      expect(await read()).toEqual({ state: "due", amount: 4900, currency: "usd", nextAttempt: 1900000000 });
      expect(await read({ amount_remaining: 1200, next_payment_attempt: null })).toEqual({ state: "due", amount: 1200, currency: "usd", nextAttempt: null });
      expect(await read({ status: "uncollectible", next_payment_attempt: null })).toMatchObject({ state: "due", nextAttempt: null });
    });
    it("reads a paid invoice as settled", async () => {
      expect(await read({ status: "paid", amount_remaining: 0, next_payment_attempt: null })).toEqual({ state: "settled" });
    });
    // renewal-voids.ts and 0526: only a renewal created after the voided one, once paid, clears it.
    it("reads a voided invoice as void, with the oldest later renewal the owner can pay", async () => {
      const list = vi.mocked(Object.getPrototypeOf(stripe.invoices).list);
      const voided = { status: "void", next_payment_attempt: null, status_transitions: { voided_at: 1800500000, paid_at: null } };
      const later = { ...failed, id: "in_2", created: 1800100000, billing_reason: "subscription_cycle", next_payment_attempt: null,
        status_transitions: { voided_at: null, paid_at: null } };
      const newer = { id: "in_2", amount: 4900, currency: "usd", nextAttempt: null, hosted: "https://invoice.stripe.com/i/demo" };
      list.mockResolvedValue({ data: [{ ...later, id: "in_3", created: 1800200000 }, later], has_more: false });
      expect(await read(voided)).toEqual({ state: "void", newer });
      expect(list).toHaveBeenCalledWith({ customer: "cus_1", subscription: "sub_1", created: { gt: 1800000000 }, limit: 100 });
      list.mockResolvedValue({ data: [{ ...later, status: "uncollectible" }], has_more: false });
      expect(await read(voided)).toEqual({ state: "void", newer });
      for (const patch of [{ billing_reason: "subscription_update" }, { status: "draft" }, { status: "void" }, { hosted_invoice_url: null },
        { status: "paid", amount_remaining: 0, status_transitions: { voided_at: null, paid_at: 1800400000 } }]) {
        list.mockResolvedValue({ data: [{ ...later, ...patch }], has_more: false });
        expect(await read(voided)).toEqual({ state: "void", newer: null });
      }
      list.mockResolvedValue({ data: [{ ...later, customer: "cus_other" }], has_more: false });
      await expect(read(voided)).rejects.toThrow("Unexpected");
    });
    it("reads a voided invoice as settled once a later renewal was paid after the void, while Hone catches up", async () => {
      vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...failed, id: "in_2", created: 1800100000,
        billing_reason: "subscription_cycle", status: "paid", amount_remaining: 0, status_transitions: { voided_at: null, paid_at: 1800600000 } }], has_more: false });
      expect(await read({ status: "void", status_transitions: { voided_at: 1800500000, paid_at: null } })).toEqual({ state: "settled" });
    });
    it("refuses an invoice that is not this studio's, or one it cannot read", async () => {
      for (const patch of [{ id: "in_other" }, { livemode: true }, { customer: "cus_other" }, { status: "draft" }, { amount_remaining: 0 },
        { parent: { subscription_details: { subscription: "sub_other" } } }]) {
        await expect(read(patch)).rejects.toThrow("Unexpected");
      }
    });
  });
});
