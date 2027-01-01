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
  status: "active", currency: "usd", items: { data: [{ current_period_end: 1900000000 }] }, collection_method: "charge_automatically" };
const monthlyItem = { current_period_end: 1900000000, quantity: 1, price: {
  id: "price_historical", unit_amount: 3900, unit_amount_decimal: "3900", currency: "usd", livemode: false,
  type: "recurring", billing_scheme: "per_unit", recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
} };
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
  const catalog = { HONE_STRIPE_PRICE_SOLO: "price_now", HONE_STRIPE_PRICE_STUDIO: "price_full",
    HONE_STRIPE_EARLIER_PRICES: "price_historical:solo:3900,price_early:studio:7900" };
  const profile = () => readBillingProfile(stripe, customer.id, sub.id, false, catalog);
  it("returns only masked identifiers and the effective card and renewal", async () => {
    expect(await profile()).toEqual({ hasMethod: true, card: { brand: "visa", last4: "4242", expires: "03/2030" },
      ends: null, renews: 1900000000, taxIds: [{ type: "US EIN", last4: "4567" }], monthly: null, monthlyPlan: null });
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
    getSub.mockResolvedValue({ ...sub, items: { data: [monthlyItem], has_more: false } });
    expect(await profile()).toMatchObject({ monthly: 3900, monthlyPlan: "solo" });
    getSub.mockResolvedValue({ ...sub, items: { data: [monthlyItem, monthlyItem], has_more: false } });
    expect(await profile()).toMatchObject({ monthly: null });
  });
  it.each([
    ["price_now", 4900, "solo"],
    ["price_full", 9900, "studio"],
    ["price_early", 7900, "studio"],
  ] as const)("identifies the exact registered plan and charge for %s", async (id, amount, plan) => {
    const item = { ...monthlyItem, price: { ...monthlyItem.price, id, unit_amount: amount, unit_amount_decimal: String(amount) + ".00" } };
    vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve).mockResolvedValue({
      ...sub, items: { data: [item], has_more: false },
    });
    const details = await profile();
    expect(details).toMatchObject({ monthly: amount, monthlyPlan: plan });
    expect(JSON.stringify(details)).not.toContain(id);
  });
  it.each([
    ["3900.00", 3900], ["3900.000000000001", null], ["3899.999999999999", null],
  ] as const)("checks SDK decimal %s without losing sub-cent differences", async (raw, expected) => {
    const item = { ...monthlyItem, price: { ...monthlyItem.price, unit_amount_decimal: Stripe.Decimal.from(raw) } };
    vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve).mockResolvedValue({
      ...sub, items: { data: [item], has_more: false },
    });
    expect(await profile()).toMatchObject({
      monthly: expected, monthlyPlan: expected === null ? null : "solo", renews: 1900000000, hasMethod: true,
    });
  });
  it("requires a price registered to one plan and available in the active catalog", async () => {
    const item = { ...monthlyItem, price: { ...monthlyItem.price, id: "price_now", unit_amount: 4900, unit_amount_decimal: "4900" } };
    vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve).mockResolvedValue({
      ...sub, items: { data: [item], has_more: false },
    });
    for (const env of [{}, { ...catalog, HONE_STRIPE_PRICE_STUDIO: "price_now" }]) {
      expect(await readBillingProfile(stripe, customer.id, sub.id, false, env)).toMatchObject({
        monthly: null, monthlyPlan: null, renews: 1900000000, hasMethod: true,
      });
    }
  });
  it.each([
    ["absent ID", { id: undefined }],
    ["unregistered ID", { id: "price_unrelated" }],
    ["registered ID with a different price", { id: "price_now" }],
    ["incorrect previous price", { unit_amount: 3800, unit_amount_decimal: "3800" }],
    ["sub-cent amount", { unit_amount_decimal: "3900.000000000001" }],
    ["tiered price", { billing_scheme: "tiered" }],
    ["transformed units", { transform_quantity: { divide_by: 2, round: "up" } }],
    ["usage billing", { recurring: { ...monthlyItem.price.recurring, usage_type: "metered" } }],
    ["annual price", { recurring: { ...monthlyItem.price.recurring, interval: "year" } }],
    ["quarterly price", { recurring: { ...monthlyItem.price.recurring, interval_count: 3 } }],
    ["unknown cadence", { recurring: null }],
    ["CAD price", { currency: "cad" }],
    ["other mode", { livemode: true }],
    ["missing amount", { unit_amount: null }],
    ["zero amount", { unit_amount: 0 }],
    ["fractional cent", { unit_amount: 3950.5 }],
    ["negative amount", { unit_amount: -1 }],
  ] as const)("keeps card and renewal details without presenting a monthly rate for a %s", async (_, patch) => {
    const item = { ...monthlyItem, price: { ...monthlyItem.price, ...patch } };
    vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve).mockResolvedValue({
      ...sub, items: { data: [item], has_more: false },
    });
    expect(await profile()).toMatchObject({ monthly: null, renews: 1900000000, card: { last4: "4242" } });
  });
  it.each([
    { data: [{ ...monthlyItem, quantity: 2 }], has_more: false },
    { data: [{ ...monthlyItem, quantity: undefined }], has_more: false },
    { data: [monthlyItem], has_more: true },
  ])("requires a complete single-unit subscription for a monthly rate ($#)", async items => {
    vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve).mockResolvedValue({ ...sub, items });
    expect(await profile()).toMatchObject({ monthly: null, hasMethod: true });
  });
  it("does not show the default USD price when the subscription uses a different currency", async () => {
    vi.mocked(Object.getPrototypeOf(stripe.subscriptions).retrieve).mockResolvedValue({
      ...sub, currency: "cad", items: { data: [monthlyItem], has_more: false },
    });
    expect(await profile()).toMatchObject({ monthly: null, hasMethod: true });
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

  it.each([
    ["repeated page row", { data: [invoice, invoice], has_more: false }],
    ["repeated cursor", { data: [{ ...invoice, id: "in_last" }], has_more: true }],
    ["missing identifier", { data: [{ ...invoice, id: null }], has_more: true }],
    ["unusable invoice cursor", { data: [{ ...invoice, id: "in_request/path" }], has_more: true }],
    ["oversized response", { data: Array.from({ length: 7 }, (_, i) => ({ ...invoice, id: "in_" + i })), has_more: false }],
    ["empty continuation", { data: [], has_more: true }],
    ["unknown continuation", { data: [invoice] }],
    ["an empty string in place of invoices", { data: "", has_more: false }],
    ["an object in place of invoices", { data: { length: 0 }, has_more: false }],
    ["invalid continuation", { data: [invoice], has_more: "false" }],
  ] as const)("refuses an ambiguous invoice history with %s", async (_detail, page) => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue(page);
    const refunds = vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list");
    await expect(readBillingInvoices(stripe, customer.id, sub.id, false, "in_last")).rejects.toThrow();
    expect(refunds).not.toHaveBeenCalled();
  });

  it.each([
    "unexpected payment type", "duplicate refund", "duplicate conflicting status", "absent refund identity", "unreadable refund identity",
    "unknown refund status", "missing refund status", "no payments boundary", "no refunds boundary",
    "malformed payments boundary", "malformed refunds boundary",
  ] as const)("keeps a document but withholds an unreliable refund total for %s", async problem => {
    const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
      amount_paid: 4900, status: "paid", currency: "usd", livemode: false };
    if (problem === "unexpected payment type") payment.payment.type = "charge";
    const paymentLimit = problem === "no payments boundary" ? {} : { has_more: problem === "malformed payments boundary" ? 0 : false };
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      amount_paid: 4900, payments: { data: [payment], ...paymentLimit } }], has_more: true });
    const first = { id: "re_a", amount: 2450, currency: "usd", status: "succeeded", payment_intent: "pi_1" };
    const second = { ...first, id: problem.startsWith("duplicate") ? first.id :
      problem === "absent refund identity" ? undefined : problem === "unreadable refund identity" ? " " : "re_b",
      status: problem === "unknown refund status" ? "unrecognized" : problem === "missing refund status" ? undefined :
        problem === "duplicate conflicting status" ? "failed" : "succeeded" };
    const refundLimit = problem === "no refunds boundary" ? {} : { has_more: problem === "malformed refunds boundary" ? 0 : false };
    const refunds = vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockResolvedValue({
      data: [first, second], ...refundLimit });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    expect(initial.next).toBe(invoice.id);
    expect(initial.rows[0]).toMatchObject({ amountPaid: 4900, refunded: null, pdf: invoice.invoice_pdf });
    expect(refunds).toHaveBeenCalledTimes(problem.includes("payments boundary") || problem === "unexpected payment type" ? 0 : 1);
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain("Refund status unavailable");
    expect(html).not.toContain(">Refunded<");
  });

  it.each(["", { length: 0 }, null, undefined])("does not mistake malformed refund data %j for zero refunds", async data => {
    const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
      amount_paid: 4900, status: "paid", currency: "usd", livemode: false };
    const list = vi.mocked(Object.getPrototypeOf(stripe.invoices).list);
    const refunds = vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list");
    list.mockResolvedValue({ data: [{ ...invoice, amount_paid: 4900, payments: { data, has_more: false } }], has_more: false });
    expect((await readBillingInvoices(stripe, customer.id, sub.id, false)).rows[0].refunded).toBeNull();
    expect(refunds).not.toHaveBeenCalled();
    list.mockResolvedValue({ data: [{ ...invoice, amount_paid: 4900, payments: { data: [payment], has_more: false } }], has_more: false });
    refunds.mockResolvedValueOnce({ data, has_more: false }).mockResolvedValueOnce({ data: [], has_more: false });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    expect(initial.rows[0]).toMatchObject({ amountPaid: 4900, refunded: null, pdf: invoice.invoice_pdf });
    expect(renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }))).toContain("Refund status unavailable");
    expect((await readBillingInvoices(stripe, customer.id, sub.id, false)).rows[0].refunded).toBe(0);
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
      else refunds.mockResolvedValue({ data: [{ id: "re_a", amount: 4900, status: "succeeded",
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

  it.each([[4900, "succeeded", 4900], [900, "succeeded", 900], [4900, "pending", 0], [4900, "failed", 0],
    [4900, "requires_action", 0], [4900, "canceled", 0],
    [-1, "succeeded", null], [500.5, "succeeded", null]] as const)(
    "displays only completed refunds (%i %s)", async (amount, status, expected) => {
      const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
        amount_paid: 4900, status: "paid", currency: "usd", livemode: false };
      vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
        amount_paid: 4900, payments: { data: [payment], has_more: false } }], has_more: false });
      const refunds = vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockResolvedValue({
        data: [{ id: "re_a", amount, status, payment_intent: "pi_1", currency: "usd" }], has_more: false });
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
      data: [{ id: "re_a", amount, status: "succeeded", payment_intent: "pi_1", currency: "usd" }], has_more: false });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    expect(initial.rows[0]).toMatchObject({ status: "paid", refunded: amount, total: 4900 });
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain(">" + label + "<");
    expect(html).toContain(" refunded<");
    expect(html).toContain("$49");
  });

  it.each([
    [null, 100], [100, undefined], [-1, 150], [Number.MAX_SAFE_INTEGER, 150],
  ])("holds incomplete credit note details (%s before, %s after)", async (before, after) => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      pre_payment_credit_notes_amount: before, post_payment_credit_notes_amount: after }], has_more: false });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    expect(initial.rows[0].credited).toBeNull();
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain("Credit note details unavailable");
    expect(html).not.toContain("USD in credit notes");
    expect(html).toContain("$49.00 USD");
  });

  it("passes on Stripe's own tax and credited amounts", async () => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice, total: 5537, total_taxes: [{ amount: 245 }, { amount: 392 }],
      pre_payment_credit_notes_amount: 100, post_payment_credit_notes_amount: 5437 }], has_more: false });
    expect((await readBillingInvoices(stripe, customer.id, sub.id, false)).rows[0]).toMatchObject({ total: 5537, tax: 637, credited: 5537 });
  });

  it.each([
    [4900, 4900, true], [1200, 800, true], [500, 0, false], [0, 1500, false],
  ] as const)("does not add %i of post-payment notes to %i of refunds", async (notes, refunded, overlap) => {
    const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
      amount_paid: 4900, status: "paid", currency: "usd", livemode: false };
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      post_payment_credit_notes_amount: notes, amount_paid: 4900, payments: { data: [payment], has_more: false } }], has_more: false });
    vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockResolvedValue({ has_more: false, data: refunded ? [
      { id: "re_a", payment_intent: "pi_1", currency: "usd", status: "succeeded", amount: refunded },
    ] : [] });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    expect(initial.rows[0]).toMatchObject({ total: 4900, amountPaid: 4900, credited: notes, refunded });
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html.includes("USD in credit notes")).toBe(notes > 0);
    expect(html.includes("USD refunded")).toBe(refunded > 0);
    expect(html.includes("Credit notes may include the refund shown.")).toBe(overlap);
    expect(html.includes(">Refunded<")).toBe(refunded === 4900);
    expect(html).not.toContain("USD credited");
    expect(html).not.toContain("$98.00");
  });

  it("keeps a pre-payment adjustment distinct from a refund", async () => {
    const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
      amount_paid: 4000, status: "paid", currency: "usd", livemode: false };
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      pre_payment_credit_notes_amount: 900, amount_paid: 4000, payments: { data: [payment], has_more: false } }], has_more: false });
    vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockResolvedValue({ has_more: false, data: [
      { id: "re_a", payment_intent: "pi_1", currency: "usd", status: "succeeded", amount: 800 },
    ] });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain("$9.00 USD in credit notes");
    expect(html).toContain("$8.00 USD refunded");
    expect(html).not.toContain("Credit notes may include the refund shown.");
    expect(html).not.toContain(">Refunded<");
  });

  it("reconciles balance credit and two completed refunds on a former subscription with the original amount paid", async () => {
    const payment = { payment: { type: "payment_intent", payment_intent: "pi_1" }, invoice: invoice.id,
      amount_paid: 3900, status: "paid", currency: "usd", livemode: false };
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      parent: { subscription_details: { subscription: "sub_ended" } }, starting_balance: -1200, ending_balance: -200,
      amount_paid: 3900, payments: { data: [payment], has_more: false } }], has_more: false });
    const refund = { payment_intent: "pi_1", currency: "usd", status: "succeeded" };
    vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockResolvedValue({ has_more: false, data: [
      { ...refund, id: "re_a", amount: 900 }, { ...refund, id: "re_b", amount: 3000 }, { ...refund, id: "re_c", amount: 100, status: "failed" },
    ] });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    expect(initial.rows[0]).toMatchObject({ former: true, total: 4900, credited: 0, amountPaid: 3900, refunded: 3900 });
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    for (const text of ["$49.00 USD", "Account credit used: $10.00 USD", "Amount paid: $39.00 USD", "$39.00 USD refunded", ">Refunded<"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("$12.00 USD");
    expect(html).not.toContain("$2.00 USD");
  });

  it.each([
    { start: -4900, paid: 0, before: 0, after: 0, balance: "Account credit used: $49.00 USD", payment: "Amount paid: $0.00 USD" },
    { start: 600, paid: 5500, before: 0, after: 0, balance: "Earlier balance: $6.00 USD", payment: "Amount paid: $55.00 USD" },
    { start: -500, paid: 4100, before: 300, after: 100, balance: "Account credit used: $5.00 USD", payment: "Amount paid: $41.00 USD" },
  ])("distinguishes a $start balance from notes and the $paid payment", async ({ start, paid, before, after, balance, payment }) => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      starting_balance: start, ending_balance: 0, amount_paid: paid, pre_payment_credit_notes_amount: before,
      post_payment_credit_notes_amount: after }], has_more: false });
    const refunds = vi.spyOn(Object.getPrototypeOf(stripe.refunds), "list").mockRejectedValue(new Error("unexpected lookup"));
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain(balance);
    expect(html).toContain(payment);
    if (before + after > 0) expect(html).toContain("$4.00 USD in credit notes");
    else expect(html).not.toContain("USD in credit notes");
    if (paid === 0) expect(html).not.toContain("Refund status unavailable");
    else expect(html).toContain("Refund status unavailable");
    expect(html).not.toContain(">Refunded<");
    expect(refunds).not.toHaveBeenCalled();
  });

  it.each([null, -400, 0.1])("omits unverified balance adjustments when ending balance is %s", async ending => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      starting_balance: -1000, ending_balance: ending, amount_paid: 3900 }], has_more: false });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain("Amount paid: $39.00 USD");
    expect(html).not.toMatch(/Account credit used|Earlier balance/);
    expect(html).toContain("Download PDF");
  });

  it("keeps the document and known total when the paid amount is invalid", async () => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      starting_balance: -5000, ending_balance: 0, amount_paid: -100 }], has_more: false });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain("$49.00 USD");
    expect(html).toContain("Refund status unavailable");
    expect(html).not.toMatch(/Amount paid|Account credit used|>Refunded</);
    expect(html).toContain("Download PDF");
  });

  it.each([{ total: null }, { currency: null }])("preserves invoice actions without formatting a missing total or currency ($#)", async patch => {
    vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [{ ...invoice,
      ...patch, status: "open", amount_remaining: 4900 }], has_more: false });
    const initial = await readBillingInvoices(stripe, customer.id, sub.id, false);
    const html = renderToStaticMarkup(createElement(InvoiceHistory, { initial, studioId: "studio", timezone: "UTC" }));
    expect(html).toContain("Amount unavailable");
    expect(html).not.toMatch(/\$|NaN/);
    expect(html).toContain("Pay invoice");
    expect(html).toContain("Download PDF");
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
    const knownVoid = { status: "void", status_transitions: { voided_at: 1800500000 } };
    const replacement = { ...failed, id: "in_2", created: 1800100000, billing_reason: "subscription_cycle", next_payment_attempt: null };
    const laterPaid = { ...replacement, id: "in_3", status: "paid", amount_remaining: 0, status_transitions: { paid_at: 1800600000 } };
    it.each([
      ["older candidates are missing", { data: [replacement], has_more: true }],
      ["page boundary unknown", { data: [replacement] }],
      ["invalid boundary", { data: [replacement], has_more: 0 }],
      ["too many results", { data: Array.from({ length: 101 }, (_, index) => ({ ...replacement, id: "in_late_" + index })), has_more: false }],
      ["malformed data", { data: "", has_more: false }],
      ["original returned", { data: [{ ...replacement, id: "in_1" }], has_more: false }],
      ["missing identifier", { data: [{ ...replacement, id: "" }], has_more: false }],
      ["same row with inconsistent state", { data: [replacement, { ...laterPaid, id: replacement.id }], has_more: false }],
      ["same creation time", { data: [{ ...replacement, created: failed.created }], has_more: false }],
      ["paid but created before the original", { data: [{ ...laterPaid, created: failed.created - 1 }], has_more: false }],
      ["missing creation time", { data: [{ ...replacement, created: null }], has_more: false }],
      ["invalid amount", { data: [{ ...replacement, amount_remaining: 0.5 }], has_more: false }],
      ["unreadable next attempt", { data: [{ ...replacement, next_payment_attempt: "soon" }], has_more: false }],
      ["missing amount beside a later bill", { data: [{ ...replacement, amount_remaining: null }, { ...replacement, id: "in_4", created: 1800200000 }], has_more: false }],
      ["unknown currency", { data: [{ ...replacement, currency: "" }], has_more: false }],
      ["incorrect paid balance", { data: [{ ...laterPaid, amount_remaining: 200 }], has_more: false }],
      ["paid before creation", { data: [{ ...laterPaid, created: 1800800000 }], has_more: false }],
      ["unrecognized state beside open bill", { data: [{ ...laterPaid, status: null }, replacement], has_more: false }],
      ["missing reason on an apparently paid bill", { data: [{ ...laterPaid, billing_reason: null }, replacement], has_more: false }],
      ["malformed paid time", { data: [{ ...laterPaid, status_transitions: { paid_at: "1800600000" } }], has_more: false }],
      ["unproven paid time beside an open invoice", { data: [{ ...laterPaid, status_transitions: {} }, replacement], has_more: false }],
    ] as const)("keeps the original void without proposing payment or claiming settlement for %s", async (_, result) => {
      vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue(result);
      expect(await read(knownVoid)).toEqual({ state: "void", newer: null });
    });
    it.each([null, "1800500000", 1799999999])("requires a valid time of void before suggesting a replacement (%s)", async at => {
      vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({ data: [laterPaid, replacement], has_more: false });
      expect(await read({ status: "void", status_transitions: { voided_at: at } })).toEqual({ state: "void", newer: null });
    });
    it("accepts a complete page at the limit and a paid renewal exactly at the time of void", async () => {
      const list = vi.mocked(Object.getPrototypeOf(stripe.invoices).list);
      const full = Array.from({ length: 100 }, (_, index) => ({ ...replacement, id: "in_item_" + index, created: 1800100000 - index }));
      list.mockResolvedValueOnce({ data: full, has_more: false });
      expect(await read(knownVoid)).toMatchObject({ state: "void", newer: { id: "in_item_99" } });
      list.mockResolvedValueOnce({ data: [{ ...laterPaid, status_transitions: { paid_at: 1800500000 } }], has_more: false });
      expect(await read(knownVoid)).toEqual({ state: "settled" });
    });
    it("does not offer the original void for payment when the later invoice read is interrupted", async () => {
      vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockRejectedValue(new Error("synthetic transport"));
      expect(await read(knownVoid)).toEqual({ state: "void", newer: null });
    });
    it.each([{ livemode: true }, { customer: "cus_other" }, { parent: { subscription_details: { subscription: "sub_other" } } }])(
      "refuses mixed ownership even if a different row indicates settlement", async patch => {
        vi.mocked(Object.getPrototypeOf(stripe.invoices).list).mockResolvedValue({
          data: [laterPaid, { ...replacement, ...patch }], has_more: false,
        });
        await expect(read(knownVoid)).rejects.toThrow("Unexpected");
      },
    );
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
