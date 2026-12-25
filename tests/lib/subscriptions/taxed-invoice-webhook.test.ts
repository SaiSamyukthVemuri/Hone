import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, STUDIO_PRICE, subscription, taxed, taxOff, untaxed } from "./helpers/fake-billing-client";

// Synthetic ids only. The webhook route with Stripe Tax on the invoice. Before this check a taxed invoice was compared with
// the plain plan price: a buyer paid and got no studio, and a failed renewal left no warning, no lock and no alert.

const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";

type Row = Record<string, unknown> & { id: string; event: string; severity: string; safe_details: Record<string, unknown> };
const S = vi.hoisted(() => ({
  rows: [] as Row[],
  applied: [] as Record<string, unknown>[],
  outcome: "recorded",
  type: "invoice.paid",
  invoice: {} as Record<string, unknown>,
  sub: {} as Record<string, unknown>,
  insertFails: false,
}));

vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: async () => undefined }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "apply_hone_billing_invoice") S.applied.push(args);
      if (fn === "read_hone_renewal_invoices_to_reconcile") return { data: [], error: null };
      return { data: fn === "apply_hone_billing_invoice" ? S.outcome : null, error: null };
    },
    from: () => ({
      insert: async (row: Row) => {
        if (S.insertFails) return { error: { code: "57014" } };
        if (S.rows.some((r) => r.id === row.id)) return { error: { code: "23505" } };
        S.rows.push(row);
        return { error: null };
      },
    }),
  }),
}));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({
    constructEvent: (raw: string): BillingEvent => ({
      id: raw, type: S.type, created: 1_800_000_000, livemode: false,
      object: { id: "in_a", mode: null, client_reference_id: null, subscription: "sub_a", metadata: {} },
    }),
    readInvoice: async () => S.invoice,
    retrieveSubscription: async () => S.sub,
  }),
}));

const { POST } = await import("@/app/api/billing/webhook/route");
const deliver = async (id = "evt_a") => (await POST(new Request("http://localhost/api/billing/webhook", {
  method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: id,
}))).status;
const invoice = (over: Record<string, unknown> = {}) => ({
  id: "in_a", subscription: "sub_a", customer: "cus_a", reason: "subscription_cycle", status: "paid", currency: "usd",
  live: false, price: SOLO_PRICE, ...taxed(4900, [637]), ...over,
});

let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  S.rows.length = 0;
  S.applied.length = 0;
  Object.assign(S, { outcome: "recorded", type: "invoice.paid", insertFails: false, invoice: invoice() });
  S.sub = { ...subscription({ id: "sub_a", customer: "cus_a", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" } }) };
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  logs.mockRestore();
  vi.unstubAllEnvs();
});

describe("a payment with tax on top opens or renews the studio", () => {
  it("a first Solo payment", async () => {
    S.outcome = "provisioned";
    S.invoice = invoice({ reason: "subscription_create" });
    expect(await deliver()).toBe(200);
    expect(S.applied).toHaveLength(1);
    expect(S.applied[0]).toMatchObject({ p_attempt: ATTEMPT, p_plan: "solo", p_kind: "initial_paid", p_invoice: "in_a" });
    expect(S.rows).toEqual([]);
  });

  it("a first Studio payment", async () => {
    S.outcome = "provisioned";
    S.invoice = invoice({ reason: "subscription_create", price: STUDIO_PRICE, ...taxed(9900, [1287]) });
    S.sub = { ...subscription(
      { id: "sub_a", customer: "cus_a", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "studio" } },
      { id: STUDIO_PRICE, unit_amount: 9900 },
    ) };
    expect(await deliver()).toBe(200);
    expect(S.applied[0]).toMatchObject({ p_plan: "studio", p_kind: "initial_paid" });
  });

  it("an agreed $1 price, by Hone's own coupon for this plan", async () => {
    S.outcome = "provisioned";
    const agreed = { reason: "subscription_create", discount: 4800, total: 113, amountPaid: 113, collected: 113, taxes: taxed(4900, [13]).taxes };
    S.invoice = invoice({ ...agreed, coupon: "hone_1usd_solo_3m" });
    expect(await deliver()).toBe(200);
    expect(S.applied[0]).toMatchObject({ p_plan: "solo", p_kind: "initial_paid" });
    for (const coupon of ["hone_1usd_studio_3m", "other", null]) {
      S.invoice = invoice({ ...agreed, coupon });
      await deliver("evt_" + coupon);
    }
    S.invoice = invoice({ reason: "subscription_create", coupon: "hone_1usd_solo_3m" });
    await deliver("evt_undiscounted");
    expect(S.applied).toHaveLength(1);
  });

  it("a renewal", async () => {
    expect(await deliver()).toBe(200);
    expect(S.applied[0]).toMatchObject({ p_kind: "renewal_paid" });
    expect(S.rows).toEqual([]);
  });
});

describe("a failed renewal with tax on top", () => {
  beforeEach(() => {
    S.type = "invoice.payment_failed";
    S.invoice = invoice({ status: "open", amountPaid: 0, collected: 0 });
  });

  it("is recorded, so the warning, the seven days and the pause follow", async () => {
    expect(await deliver()).toBe(200);
    expect(S.applied).toHaveLength(1);
    expect(S.applied[0]).toMatchObject({ p_kind: "renewal_failed", p_invoice: "in_a" });
    expect(S.rows).toEqual([]);
  });

  it.each<[string, () => void, string, string | null]>([
    ["a wrong total", () => { S.invoice.total = 5538; }, "unrecognized_total", ATTEMPT],
    ["another base amount", () => { Object.assign(S.invoice, untaxed(5900), { amountPaid: 0, collected: 0 }); }, "unrecognized_amount", ATTEMPT],
    ["an unknown price", () => { S.invoice.price = "price_old"; }, "unrecognized_price", ATTEMPT],
    ["another customer", () => { S.invoice.customer = "cus_b"; }, "subscription_not_recognized", ATTEMPT],
    ["a changed quantity", () => { (S.sub.items as { quantity: number }[])[0].quantity = 2; }, "subscription_not_recognized", ATTEMPT],
    ["a malformed restart id", () => { (S.sub.metadata as Record<string, string>).hone_restart_id = "x"; }, "restart_not_recognized", ATTEMPT],
    ["no signup id", () => { S.sub.metadata = { hone_user_id: USER }; }, "subscription_not_recognized", null],
  ])("refused for %s, it leaves one critical alert however often Stripe retries", async (_label, change, reason, attempt) => {
    change();
    expect(await deliver()).toBe(200);
    expect(await deliver("evt_b")).toBe(200);
    expect(S.applied).toEqual([]);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({
      severity: "critical", event: "failed_renewal_refused_for_operator",
      safe_details: { attempt_id: attempt, subscription_id: "sub_a", invoice_id: "in_a", reason },
    });
  });

  it("a refusal whose alert cannot be stored is not acknowledged", async () => {
    S.invoice.total = 5538;
    S.insertFails = true;
    expect(await deliver()).toBe(503);
  });

  it("without tax it is recorded too, and the tax is reported only once the money is in", async () => {
    Object.assign(S.invoice, taxOff(), { amountPaid: 0, collected: 0 });
    expect(await deliver()).toBe(200);
    expect(S.applied[0]).toMatchObject({ p_kind: "renewal_failed" });
    expect(S.rows).toEqual([]);
  });

  it("CONTROL: a failed first payment and an invoice voided since leave nothing", async () => {
    Object.assign(S.invoice, { reason: "subscription_create", total: 5538 });
    expect(await deliver()).toBe(200);
    S.invoice = invoice({ status: "void", total: 5538 });
    expect(await deliver("evt_b")).toBe(200);
    expect(S.applied).toEqual([]);
    expect(S.rows).toEqual([]);
  });
});

describe("a paid invoice the check refuses is never lost", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["a price Hone does not sell", { price: "price_other" }, "unrecognized_price"],
    ["another currency", { currency: "cad" }, "unrecognized_currency"],
    ["another base amount", untaxed(5900), "unrecognized_amount"],
    ["a discount nobody authorised", { discount: 100, total: 5437, amountPaid: 5437, collected: 5437 }, "unrecognized_discount"],
    ["tax inside the price", { taxes: [{ amount: 637, behavior: "inclusive", reason: "standard_rated", tax: null }] }, "unrecognized_tax"],
    ["a wrong total", { total: 5538, amountPaid: 5538, collected: 5538 }, "unrecognized_total"],
  ])("%s", async (_label, over, reason) => {
    S.invoice = invoice({ reason: "subscription_create", ...over });
    expect(await deliver()).toBe(200);
    expect(await deliver("evt_b")).toBe(200);
    expect(S.applied).toEqual([]);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({
      severity: "critical", event: "paid_invoice_unrecognized_for_operator", stripe_event_id: "evt_a",
      safe_details: { attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a", reason },
    });
    S.rows.length = 0;
    S.insertFails = true;
    expect(await deliver("evt_c")).toBe(503);
  });
});

describe("tax that needs an operator never costs the customer the studio", () => {
  const unregistered = { ...taxed(4900, [0], "not_collecting"), place: { country: "US", state: "TX" } };

  it("a place without a registration is a warning with the place only, once a month", async () => {
    S.invoice = invoice(unregistered);
    expect(await deliver()).toBe(200);
    expect(await deliver("evt_b")).toBe(200);
    expect(S.applied).toHaveLength(2);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({ severity: "warning", event: "subscription_tax_not_collected_for_operator", stripe_event_id: null, studio_id: null });
    expect(S.rows[0].safe_details).toEqual({ country: "US", state: "TX", tax_reason: "not_collecting", month: "2027-01" });
    expect(JSON.stringify(S.rows[0])).not.toMatch(new RegExp("sub_a|cus_a|in_a|" + ATTEMPT + "|" + USER));
  });

  it.each([["off", taxOff()], ["failed", { automaticTax: { enabled: true, status: "failed" } }]])(
    "automatic tax %s: the first payment opens the studio, a renewal is recorded, and both are reported", async (_status, over) => {
      S.outcome = "provisioned";
      S.invoice = invoice({ ...over, reason: "subscription_create" });
      expect(await deliver()).toBe(200);
      expect(S.applied[0]).toMatchObject({ p_kind: "initial_paid" });
      expect(S.rows).toHaveLength(1);
      S.outcome = "recorded";
      S.invoice = invoice({ ...over, id: "in_a" });
      expect(await deliver("evt_b")).toBe(200);
      expect(S.applied[1]).toMatchObject({ p_kind: "renewal_paid" });
    });

  it("the report names the subscription and Stripe's tax status", async () => {
    S.invoice = invoice(taxOff());
    expect(await deliver()).toBe(200);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({
      severity: "critical", event: "subscription_tax_off_for_operator",
      safe_details: { attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a", tax_status: "off" },
    });
  });

  it("a report that cannot be stored is sent again by Stripe, after the payment was applied", async () => {
    S.invoice = invoice(unregistered);
    S.insertFails = true;
    expect(await deliver()).toBe(503);
    expect(S.applied).toHaveLength(1);
    S.insertFails = false;
    S.outcome = "duplicate";
    expect(await deliver()).toBe(200);
    expect(S.rows).toHaveLength(1);
  });

  it("CONTROL: a normal zero leaves no report", async () => {
    S.invoice = invoice({ ...taxed(4900, [0], "product_exempt"), place: { country: "US", state: "CA" } });
    expect(await deliver()).toBe(200);
    expect(S.applied).toHaveLength(1);
    expect(S.rows).toEqual([]);
  });
});
