import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, subscription, taxed, taxOff, untaxed } from "./helpers/fake-billing-client";

// Synthetic ids only. Stripe turns automatic tax off without a word when an address gives no place. Hone turns it on again,
// asks the owner for the address, tells the operator, and never treats any of it as a failed payment. An owner hears about
// the first charge with tax before it is made.
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const RENEWS = 1_802_592_000;
const RENEWS_AT = new Date(RENEWS * 1000).toISOString();

type Tax = { amount: number; tax: string | null };
type Row = { id: string; event: string; severity: string; message: string; safe_details: Record<string, unknown> };
const S = vi.hoisted(() => ({
  rows: [] as Row[], calls: [] as [string, Record<string, unknown>][], turned: [] as string[], type: "", object: {} as Record<string, unknown>,
  sub: {} as Record<string, unknown>, invoice: {} as Record<string, unknown>, place: true, next: [] as Tax[], before: [] as Tax[] | null, sent: [] as string[],
  owed: true as unknown, insertFails: false, stripeDown: false,
  renewals: [] as unknown[], older: null as Record<string, unknown> | null,
}));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: async () => undefined }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      S.calls.push([fn, args]);
      const answers: Record<string, unknown> = {
        apply_hone_billing_invoice: "recorded", read_hone_renewal_invoices_to_reconcile: S.renewals, record_hone_renewal_invoice_voided: "voided", owe_hone_tax_notice: S.owed,
        owe_hone_tax_start: S.owed, owe_hone_renewal_notice: S.owed, hone_taxes_announced: S.sent, record_hone_cancel_schedule: true,
      };
      return S.owed === "error" && fn.startsWith("owe_") ? { data: null, error: { message: "x" } } : { data: answers[fn] ?? null, error: null };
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
      object: { id: null, mode: null, client_reference_id: null, subscription: null, metadata: {}, ...S.object },
    }),
    readInvoice: async (id: string) => (S.older?.id === id ? S.older : S.invoice),
    retrieveSubscription: async () => S.sub,
    customerSubscriptions: async () => [S.sub],
    turnTaxOn: async (id: string) => {
      if (S.stripeDown) throw new Error("Stripe is away");
      S.turned.push(id);
      return S.place ? "on" : "no_place";
    },
    readRenewalPreview: async () => ({ taxes: S.next }),
    taxesOfInvoiceBefore: async () => S.before,
  }),
}));

const { POST } = await import("@/app/api/billing/webhook/route");
const deliver = async (type: string, object: Record<string, unknown>, id = "evt_a") => {
  Object.assign(S, { type, object });
  return (await POST(new Request("http://localhost/api/billing/webhook", { method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: id }))).status;
};
const sub = (over: Parameters<typeof subscription>[0] = {}) => ({ ...subscription(
  { id: "sub_a", customer: "cus_a", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" }, ...over }, {}, { current_period_end: RENEWS },
) });
const off = (disabled_reason: string | null = "requires_location_inputs") => ({ automatic_tax: { enabled: false, disabled_reason } });
const invoice = (over: Record<string, unknown> = {}) => ({
  id: "in_a", subscription: "sub_a", customer: "cus_a", reason: "subscription_cycle", status: "paid", currency: "usd", live: false, price: SOLO_PRICE,
  created: RENEWS + 3600, periodStart: RENEWS, finalizationError: null, ...taxed(4900, [637]), ...over,
});
const owedBy = (command: RegExp) => S.calls.filter(([fn]) => command.test(fn)).map(([, args]) => args);
const notices = () => owedBy(/^owe_hone_tax/);
const reminders = () => owedBy(/^owe_hone_renewal_notice$/);
const renewal = { p_attempt: ATTEMPT, p_subscription: "sub_a", p_renews_at: RENEWS_AT };
const notice = (kind: string) => ({ ...renewal, p_kind: kind });
const start = (...p_taxes: string[]) => ({ ...renewal, p_taxes });
const [HST, GST, PST] = ["CA/hst", "CA/gst", "CA-BC/pst"];
const line = (amount: number, tax: string | null) => ({ amount, tax });
const applied = () => S.calls.filter(([fn]) => fn === "apply_hone_billing_invoice").map(([, args]) => args.p_kind);
const locked = () => S.calls.filter(([fn]) => /canceled|ended|apply_/.test(fn));

let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  for (const list of [S.rows, S.calls, S.turned]) list.length = 0;
  Object.assign(S, { sub: sub(), invoice: invoice(untaxed()), place: true, next: [], before: [], sent: [], owed: true, insertFails: false, stripeDown: false, renewals: [], older: null });
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  logs.mockRestore();
  vi.unstubAllEnvs();
});

const SAYS_OFF = [
  ["Stripe says it turned tax off", "customer.subscription.updated", { id: "sub_a" }],
  ["the renewal is near", "invoice.upcoming", { subscription: "sub_a" }],
  ["the address was changed", "customer.updated", { id: "cus_a" }],
] as const;

describe("automatic tax that Stripe turned off", () => {
  it.each(SAYS_OFF)("is turned on again when %s, and nobody is bothered", async (_when, type, object) => {
    S.sub = sub(off());
    expect(await deliver(type, object)).toBe(200);
    expect(S.turned).toEqual(["sub_a"]);
    expect(notices()).toEqual([]);
    expect(S.rows).toEqual([]);
    expect(locked()).toEqual([]);
  });

  it.each(SAYS_OFF)("stays off without a usable address when %s: one email owed, one alert, access untouched", async (_when, type, object) => {
    S.sub = sub(off());
    S.place = false;
    expect(await deliver(type, object)).toBe(200);
    expect(await deliver(type, object, "evt_b")).toBe(200);
    expect(notices()).toEqual([notice("tax_address"), notice("tax_address")]);
    expect(S.rows.map((r) => [r.event, r.severity, r.safe_details])).toEqual([
      ["subscription_tax_address_for_operator", "critical", { attempt_id: ATTEMPT, subscription_id: "sub_a", renews_at: RENEWS_AT }],
    ]);
    expect(S.rows[0].message).toContain("This is not a failed payment and the studio stays open.");
    expect(locked()).toEqual([]);
  });

  it("is turned on again after a payment without tax, so it cannot stay off", async () => {
    S.sub = sub(off(null));
    S.invoice = invoice(taxOff());
    expect(await deliver("invoice.paid", { id: "in_a", subscription: "sub_a" })).toBe(200);
    expect(applied()).toEqual(["renewal_paid"]);
    expect(S.turned).toEqual(["sub_a"]);
    expect(S.rows.map((r) => r.event)).toEqual(["subscription_tax_off_for_operator"]);
  });

  it("never keeps a paid studio locked: an older voided invoice is cleared even while Stripe refuses to turn tax on", async () => {
    Object.assign(S, {
      sub: sub(off(null)), invoice: invoice(taxOff()), stripeDown: true, renewals: [{ invoice_id: "in_old", paid: false }, { invoice_id: "in_a", paid: true }],
      older: { ...invoice(untaxed()), id: "in_old", status: "void", created: RENEWS - 3600 },
    });
    expect(await deliver("invoice.paid", { id: "in_a", subscription: "sub_a" })).toBe(503);
    expect(applied()).toEqual(["renewal_paid"]);
    expect(S.calls.filter(([fn]) => fn === "record_hone_renewal_invoice_voided").map(([, args]) => args)).toEqual([
      { p_attempt: ATTEMPT, p_invoice: "in_old", p_paid_invoice: "in_a", p_event: "evt_a" },
    ]);
  });

  it("is left to that payment while a renewal has only failed: the owner gets the payment warning and nothing about tax", async () => {
    S.sub = sub({ ...off(null), status: "past_due" });
    S.invoice = invoice({ ...taxOff(), status: "open", amountPaid: 0, collected: 0 });
    expect(await deliver("invoice.payment_failed", { id: "in_a", subscription: "sub_a" })).toBe(200);
    expect(applied()).toEqual(["renewal_failed"]);
    expect([S.turned, notices(), S.rows]).toEqual([[], [], []]);
  });

  it("is asked of Stripe again when Stripe, the queue or the alert store does not answer", async () => {
    S.sub = sub(off());
    S.stripeDown = true;
    expect(await deliver("invoice.upcoming", { subscription: "sub_a" })).toBe(503);
    Object.assign(S, { stripeDown: false, place: false, owed: "error" });
    expect(await deliver("invoice.upcoming", { subscription: "sub_a" })).toBe(503);
    Object.assign(S, { owed: true, insertFails: true });
    expect(await deliver("invoice.upcoming", { subscription: "sub_a" })).toBe(503);
  });

  it.each([
    ["ended", { status: "canceled" }], ["never finished", { status: "incomplete" }], ["ends with this period", { cancel_at_period_end: true }],
    ["ends on a set day", { cancel_at: RENEWS }], ["not one of Hone's", { metadata: {} }], ["in the other mode", { livemode: true }],
  ])("is left alone for a subscription that is %s", async (_what, over) => {
    S.sub = sub({ ...off(), ...over });
    for (const [, type, object] of SAYS_OFF) expect(await deliver(type, object)).toBe(200);
    expect([S.turned, notices(), S.rows]).toEqual([[], [], []]);
  });
});

describe("the email before the first charge with tax", () => {
  const upcoming = () => deliver("invoice.upcoming", { subscription: "sub_a" });

  it("is owed when the next invoice has tax and the last one had none", async () => {
    S.next = [line(637, HST)];
    expect(await upcoming()).toBe(200);
    expect(notices()).toEqual([start(HST)]);
    expect(S.turned).toEqual([]);
  });

  it.each([["British Columbia", PST, 343], ["Quebec", "CA-QC/qst", 489], ["Manitoba", "CA-MB/rst", 343], ["Saskatchewan", "CA-SK/pst", 294]])(
    "is owed for the second tax in %s, by its own name, when the studio already pays GST", async (_place, second, amount) => {
      Object.assign(S, { invoice: invoice(taxed(4900, [245, 0], "standard_rated", [GST, second])), next: [line(245, GST), line(amount, second)] });
      expect(await upcoming()).toBe(200);
      expect(notices()).toEqual([start(second)]);
    });

  it("names every new tax after a move, and is not owed for a new rate of the same tax or for a tax that ends", async () => {
    Object.assign(S, { invoice: invoice(), next: [line(245, GST), line(343, PST)] });
    expect(await upcoming()).toBe(200);
    expect(notices()).toEqual([start(GST, PST)]);
    S.invoice = invoice(taxed(4900, [245, 343]));
    for (const next of [[line(294, GST), line(392, PST)], [line(245, GST)], [line(245, GST), line(0, HST)]]) {
      S.next = next;
      expect(await upcoming()).toBe(200);
    }
    expect(notices()).toHaveLength(1);
  });

  it("is asked for again when Stripe gives a tax without its name, instead of passing it over", async () => {
    S.next = [line(637, null)];
    expect(await upcoming()).toBe(503);
    expect(notices()).toEqual([]);
  });

  it("is owed too when tax had to be turned on first", async () => {
    Object.assign(S, { sub: sub(off(null)), next: [line(637, HST)] });
    expect(await upcoming()).toBe(200);
    expect(S.turned).toEqual(["sub_a"]);
    expect(notices()).toEqual([start(HST)]);
  });

  it("is not owed when the last payment already had tax, or when the next one has none", async () => {
    Object.assign(S, { next: [line(637, HST)], invoice: invoice() });
    expect(await upcoming()).toBe(200);
    Object.assign(S, { next: [line(0, HST)], invoice: invoice(untaxed()) });
    expect(await upcoming()).toBe(200);
    expect(notices()).toEqual([]);
  });

  it.each([[7, [start(HST)]], [9, []]])("a move to a taxed place %i days before the renewal: looked at once when Stripe's own notice is already past", async (days, owed) => {
    vi.useFakeTimers({ now: (RENEWS - days * 86_400) * 1000, toFake: ["Date"] });
    try {
      S.next = [line(637, HST)];
      expect(await deliver("customer.updated", { id: "cus_a" })).toBe(200);
      expect(await deliver("customer.updated", { id: "cus_a" }, "evt_b")).toBe(200);
      expect(notices()).toEqual(owed.flatMap((one) => [one, one]));
      expect([S.rows, S.turned]).toEqual([[], []]);
    } finally {
      vi.useRealTimers();
    }
  });

  const inDays = async (days: number, run: () => Promise<unknown>) => {
    vi.useFakeTimers({ now: (RENEWS - days * 86_400) * 1000, toFake: ["Date"] });
    try { await run(); } finally { vi.useRealTimers(); }
  };
  const changed = () => deliver("customer.subscription.updated", { id: "sub_a" });

  it("is owed when an owner takes back the end two days before the renewal, after that end is cleared", () => inDays(2, async () => {
    Object.assign(S, { sub: sub({ cancel_at: RENEWS }), next: [line(637, HST)] });
    expect(await changed()).toBe(200);
    expect(notices()).toEqual([]);
    S.sub = sub();
    expect(await changed()).toBe(200);
    expect(S.calls.slice(-2)).toEqual([["record_hone_cancel_schedule", expect.objectContaining({ p_cancel_at: null })], ["owe_hone_tax_start", start(HST)]]);
  }));

  it("is left to Stripe's own notice when that end is taken back nine days before", () => inDays(9, async () => {
    S.next = [line(637, HST)];
    expect(await changed()).toBe(200);
    expect(notices()).toEqual([]);
  }));

  const paid = () => deliver("invoice.paid", { id: "in_a", subscription: "sub_a" });
  it("a first charge with tax that nobody announced is told to the operator, once", async () => {
    S.invoice = invoice();
    expect(await paid()).toBe(200);
    expect(await paid()).toBe(200);
    expect(S.calls).toContainEqual(["hone_taxes_announced", { p_attempt: ATTEMPT, p_renews_at: RENEWS_AT }]);
    expect(S.rows.map((r) => [r.event, r.severity, r.safe_details])).toEqual([["first_tax_without_email_for_operator", "critical", {
      attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a", taxes: HST,
    }]]);
  });

  it.each([["no email was sent", []], ["the email only spoke of the first tax", [GST]]])("a second tax that was charged is told to the operator by its name when %s", async (_when, sent) => {
    Object.assign(S, { invoice: invoice(taxed(4900, [245, 343])), before: [line(245, GST), line(0, PST)], sent });
    expect(await paid()).toBe(200);
    expect(S.rows.map((r) => [r.event, r.safe_details.taxes])).toEqual([["first_tax_without_email_for_operator", PST]]);
  });

  it.each([
    ["the email was sent", { sent: [HST] }], ["the payment before had the same tax", { before: [line(637, HST)] }], ["only the rate is new", { before: [line(588, HST)] }],
    ["there was no payment before", { before: null }], ["there is no tax", { invoice: invoice(untaxed()) }],
    ["both taxes were announced, in two emails", { invoice: invoice(taxed(4900, [245, 343])), sent: [PST, GST] }],
  ])("no such alert when %s", async (_when, state) => {
    Object.assign(S, { invoice: invoice() }, state);
    expect(await paid()).toBe(200);
    expect(S.rows).toEqual([]);
  });
});

describe("the email before a renewal", () => {
  const upcoming = () => deliver("invoice.upcoming", { subscription: "sub_a" });

  it("is owed from Stripe's message seven days before, and a repeated message names the same renewal", async () => {
    expect([await upcoming(), await upcoming()]).toEqual([200, 200]);
    expect(reminders()).toEqual([renewal, renewal]);
    expect([notices(), S.rows, locked()]).toEqual([[], [], []]);
  });

  it("gives way to the email about a new tax, which says the same day and amount, so the owner gets one of the two", async () => {
    S.next = [line(637, HST)];
    expect(await upcoming()).toBe(200);
    expect([notices(), reminders()]).toEqual([[start(HST)], []]);
  });

  it("still goes out when the address gives no place, because the payment is taken without tax", async () => {
    Object.assign(S, { sub: sub(off()), place: false });
    expect(await upcoming()).toBe(200);
    expect([notices(), reminders()]).toEqual([[notice("tax_address")], [renewal]]);
  });

  it.each([
    ["ended", { status: "canceled" }], ["left unpaid, so Stripe charges nothing by itself", { status: "unpaid" }], ["ending with this period", { cancel_at_period_end: true }],
    ["ending on a set day", { cancel_at: RENEWS }], ["paused by an operator", { paused: true }], ["not one of Hone's", { metadata: {} }], ["in the other mode", { livemode: true }],
  ])("is not owed for a subscription that is %s", async (_what, over) => {
    S.sub = sub(over as Parameters<typeof subscription>[0]);
    expect(await upcoming()).toBe(200);
    expect(reminders()).toEqual([]);
  });

  it("is asked for again when the store does not answer", async () => {
    S.owed = "error";
    expect(await upcoming()).toBe(503);
  });
});

describe("news about tax that comes twice, late or out of order", () => {
  const upcoming = (id?: string) => deliver("invoice.upcoming", { subscription: "sub_a" }, id);
  const moved = () => deliver("customer.updated", { id: "cus_a" });
  const quiet = () => expect([S.rows, notices(), S.turned, locked()]).toEqual([[], [], [], []]);
  const taxNext = () => {
    S.invoice = invoice(untaxed());
    S.sub = { ...sub(), latest_invoice: "in_a" };
    S.next = [line(637, HST)];
  };

  it("the same notice twice owes the same email, which the database keeps once", async () => {
    taxNext();
    expect([await upcoming(), await upcoming()]).toEqual([200, 200]);
    expect(notices()).toEqual([start(HST), start(HST)]);
    expect([S.rows, locked()]).toEqual([[], []]);
  });

  it("a notice that comes after the renewal was already paid with that tax bothers nobody", async () => {
    taxNext();
    S.invoice = invoice({ ...taxed(4900, [637]), taxes: [line(637, HST)] });
    expect(await upcoming()).toBe(200);
    quiet();
  });

  it.each([
    ["the subscription ended", { status: "canceled" as const }],
    ["an end was set", { cancel_at_period_end: true }],
  ])("a notice or a new address that comes after %s bothers nobody", async (_when, over) => {
    taxNext();
    S.sub = { ...sub({ ...over, ...off() }), latest_invoice: "in_a" };
    expect([await upcoming(), await moved()]).toEqual([200, 200]);
    quiet();
  });

  it.each(["paid", "open", "void", "uncollectible"])("an unfinished invoice that is %s by the time Hone hears of it bothers nobody", async (status) => {
    S.invoice = invoice({ status, finalizationError: "customer_tax_location_invalid" });
    expect(await deliver("invoice.finalization_failed", { id: "in_a", subscription: "sub_a" })).toBe(200);
    quiet();
  });
});

describe("an invoice Stripe could not finish", () => {
  const failed = () => deliver("invoice.finalization_failed", { id: "in_a", subscription: "sub_a" });

  it("is told to the operator and is not a failed payment", async () => {
    S.invoice = invoice({ status: "draft", finalizationError: "tax_calculation_failed", amountPaid: 0, collected: 0 });
    expect(await failed()).toBe(200);
    expect(await failed()).toBe(200);
    expect(S.rows.map((r) => [r.event, r.safe_details])).toEqual([["subscription_invoice_unfinished_for_operator", {
      attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a", code: "tax_calculation_failed",
    }]]);
    expect(notices()).toEqual([]);
    expect(locked()).toEqual([]);
  });

  it("asks the owner for the address when that is the reason, and is quiet once the invoice is finished", async () => {
    S.invoice = invoice({ status: "draft", finalizationError: "customer_tax_location_invalid" });
    expect(await failed()).toBe(200);
    expect(notices()).toEqual([notice("tax_address")]);
    S.rows.length = 0;
    S.invoice = invoice();
    expect(await failed()).toBe(200);
    expect(S.rows).toEqual([]);
  });

  const broken = { status: "draft", finalizationError: "customer_tax_location_invalid", amountPaid: 0, collected: 0 };
  it("bothers nobody when the invoice is for something else that this Stripe account sells", async () => {
    Object.assign(S, { sub: sub({ metadata: {} }), invoice: invoice({ ...broken, price: "price_somethingElse" }) });
    expect(await failed()).toBe(200);
    expect([S.rows, notices()]).toEqual([[], []]);
  });

  it.each([
    ["at Hone's price but without Hone's own details", { metadata: {} }, null], ["that has just ended", { status: "canceled" }, ATTEMPT],
  ])("is told to the operator, and no email is owed, for a subscription %s", async (_what, over, attempt_id) => {
    Object.assign(S, { sub: sub(over), invoice: invoice(broken) });
    expect(await failed()).toBe(200);
    expect(S.rows.map((r) => [r.event, (r.safe_details as { attempt_id: unknown }).attempt_id])).toEqual([["subscription_invoice_unfinished_for_operator", attempt_id]]);
    expect(notices()).toEqual([]);
  });
});
