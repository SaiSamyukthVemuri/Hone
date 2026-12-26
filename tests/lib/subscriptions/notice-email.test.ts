import { describe, expect, it, vi } from "vitest";
import {
  deliverSubscriptionNotice,
  firstTaxEmail,
  renewalEmail,
  subscriptionEmail,
  type Notice,
} from "@/lib/subscriptions/notice-email";
import {
  ENV_ON,
  SOLO_PRICE,
  STUDIO_PRICE,
} from "./helpers/fake-billing-client";

const notice: Notice = {
  id: "test",
  lease: "lease",
  kind: "receipt",
  invoice_id: "in_1",
  customer_id: "cus_1",
  subscription_id: "sub_1",
  recipient: "owner@example.test",
  timezone: "America/Toronto",
  deadline: "2026-12-02T15:30:00.000Z",
};
const invoice = {
  id: "in_1",
  customer: "cus_1",
  subscription: "sub_1",
  live: false,
  status: "paid" as const,
  number: "HONE-0042",
  currency: "usd",
  amountPaid: 4900,
  credit: 0,
  total: 4900,
  subtotal: 4900,
  tax: 0,
  amountRemaining: 0,
  paidAt: 1795611600,
  price: SOLO_PRICE,
  period: { start: 1795611600, end: 1798203600 },
  first: false,
  restart: false,
  hostedUrl: "https://invoice.stripe.com/i/example",
};
const billingUrl = "https://hone.example.test/settings/subscription";
const from = "Hone <billing@example.test>";
const unpaid = {
  ...invoice,
  status: "open" as const,
  amountRemaining: 4900,
  amountPaid: 0,
};
const taxLine = (amount: number, tax: string) => ({ amount, behavior: "exclusive", reason: "standard_rated", tax });
const next = { live: false, customer: "cus_1", subscription: "sub_1", currency: "usd", subtotal: 4900, taxes: [taxLine(245, "CA/gst"), taxLine(343, "CA-BC/pst")], total: 5488, due: 5488 };
const inputs = () => ({
  env: ENV_ON,
  readInvoice: vi.fn(async () => invoice),
  readNext: vi.fn(async () => next),
  readCard: vi.fn(async (): Promise<{ last4: string; expires: string } | null> => ({ last4: "4242", expires: "12/2031" })),
  hasTaxPlace: vi.fn(async () => false),
  authorize: vi.fn(async () => true),
  finish: vi.fn(async () => true),
  send: vi.fn(async () => ({ data: { id: "email_1" }, error: null })),
  billingUrl,
  from,
});

// As authorize_hone_subscription_notice: the first payload hash is kept, and only the same hash is allowed again.
const database = () => {
  let kept: string | null = null;
  return vi.fn(async (hash: string) => (kept ??= hash) === hash);
};

describe("owner subscription email", () => {
  it.each([
    [SOLO_PRICE, "Solo", 4900],
    [STUDIO_PRICE, "Studio", 9900],
  ] as const)("renders real invoice values for %s", (price, label, base) => {
    const result = subscriptionEmail(
      notice,
      {
        ...invoice,
        price,
        subtotal: base,
        tax: 350,
        total: base + 350,
        amountPaid: base + 350,
      },
      ENV_ON,
      billingUrl,
      from,
    )!;
    expect(result.to).toBe(notice.recipient);
    for (const value of [
      label,
      "HONE-0042",
      "Billing period",
      "Paid on",
      "Tax: $3.50 USD",
      "Total: $" + ((base + 350) / 100).toFixed(2) + " USD",
      invoice.hostedUrl,
      "download PDFs",
      billingUrl,
    ])
      expect(result.text).toContain(value);
  });
  it("a receipt says that the plan renews until it is cancelled, and not when an end is already set", () => {
    const renews = "Your plan renews automatically every month until you cancel. You can cancel at any time in Settings, Subscription.";
    expect(subscriptionEmail(notice, invoice, ENV_ON, billingUrl, from)!.text).toContain(renews);
    expect(subscriptionEmail({ ...notice, cancel_at: "2026-12-25T17:00:00.000Z" }, invoice, ENV_ON, billingUrl, from)!.text).not.toContain("renews automatically");
  });
  // The deadline is failed_at + 168 hours in the database (tests/db/paid-studio-signup.db.test.ts pins that). This pins how
  // the email shows it in the studio's confirmed zone when the seven days cross the 14 March 2027 spring-forward: New York
  // shows 11:00 AM for a 10:00 AM failure, Vancouver (UTC-7 all year from November 2026) keeps 10:00 AM. The exact 168 hours
  // stay; the zone abbreviation tells the owner which clock the deadline is in.
  it.each([
    { timezone: "America/New_York", failedAt: "2027-03-10T15:00:00.000Z", shown: "Mar 17, 2027, 11:00 AM EDT" },
    { timezone: "America/Vancouver", failedAt: "2027-03-10T17:00:00.000Z", shown: "Mar 17, 2027, 10:00 AM PDT" },
  ])("shows a grace deadline across the spring-forward in the studio's zone ($timezone)", ({ timezone, failedAt, shown }) => {
    const deadline = new Date(Date.parse(failedAt) + 168 * 3_600_000).toISOString();
    const mail = subscriptionEmail({ ...notice, kind: "warning", timezone, deadline }, unpaid, ENV_ON, billingUrl, from)!;
    expect(mail.text).toContain(shown);
    expect(mail.text).not.toContain("EST");
  });
  it("warns with the exact local deadline, and makes paused access and recovery explicit", () => {
    for (const kind of ["warning", "paused"] as const) {
      const mail = subscriptionEmail(
        { ...notice, kind },
        unpaid,
        ENV_ON,
        billingUrl,
        from,
      )!;
      expect(mail.text).toContain("Dec 2, 2026");
      expect(mail.text).toContain("10:30");
      expect(mail.text).toContain("EST");
      expect(mail.text).toContain(
        kind === "warning" ? "keep using Hone" : "You can still view, edit and export your records, and chart visits booked before the pause.",
      );
      expect(mail.text).toContain("Pay invoice");
      expect(mail.text).toContain("Outstanding on this invoice: $49.00 USD");
    }
  });
  it("skips a paid or void invoice before a late failure notice", () => {
    for (const status of ["paid", "void"] as const)
      expect(
        subscriptionEmail(
          { ...notice, kind: "paused" },
          { ...invoice, status },
          ENV_ON,
          billingUrl,
          from,
        ),
      ).toBeNull();
  });
  it("HON-249: a live key sends for a live invoice and refuses a test one; any other key fails closed", () => {
    const LIVE = { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_fixture" };
    const mail = subscriptionEmail(notice, { ...invoice, live: true }, LIVE, billingUrl, from);
    expect(mail?.to).toBe(notice.recipient);
    expect(() => subscriptionEmail(notice, { ...invoice, live: false }, LIVE, billingUrl, from)).toThrow();
    expect(() => subscriptionEmail(notice, invoice, { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "pk_live_fixture" }, billingUrl, from)).toThrow();
  });
  it("refuses another account, subscription or invoice and an invoice in the other mode", () => {
    for (const patch of [
      { customer: "other" },
      { subscription: "other" },
      { id: "other" },
      { live: true },
    ]) {
      expect(() =>
        subscriptionEmail(
          notice,
          { ...invoice, ...patch },
          ENV_ON,
          billingUrl,
          from,
        ),
      ).toThrow();
    }
  });
  it("uses trusted billing links if the hosted invoice URL is missing or foreign", () => {
    for (const hostedUrl of [
      null,
      "https://invoice.stripe.com.example.test/i",
    ]) {
      const mail = subscriptionEmail(
        notice,
        { ...invoice, hostedUrl },
        ENV_ON,
        billingUrl,
        from,
      )!;
      expect(mail.html).toContain(billingUrl);
      expect(mail.html).not.toContain("stripe.com.example");
    }
  });
  it("uses a stable key, rechecks eligibility, requires provider acceptance and persistence", async () => {
    const ports = inputs();
    ports.authorize.mockResolvedValueOnce(false);
    expect(await deliverSubscriptionNotice(notice, ports)).toBe("skipped");
    expect(ports.send).not.toHaveBeenCalled();
    ports.finish.mockResolvedValueOnce(false);
    await expect(deliverSubscriptionNotice(notice, ports)).rejects.toThrow();
    expect(await deliverSubscriptionNotice(notice, ports)).toBe("accepted");
    expect(ports.send.mock.calls[0]).toEqual(ports.send.mock.calls[1]);
    expect(ports.authorize.mock.calls[0]).toEqual(
      ports.authorize.mock.calls[2],
    );
  });

  // Stripe signs the time of the read into hosted_invoice_url: read again after a minute, the same invoice has another link.
  const link = (time: string, signature: string, invoiceToken = "_InvoiceToken123", account = "acct_1Test", mode = "test") =>
    "https://invoice.stripe.com/i/" + account + "/" + mode + "_" + Buffer.from(account + "," + invoiceToken + "," + time).toString("base64") + "0200" + signature + "?s=ap";
  const first = link("188532968", "aBcD1234");
  const later = link("188533030", "zYxW9876");
  const refusals: [string, () => Promise<{ data: null; error: unknown }>][] = [
    ["busy", async () => ({ data: null, error: { name: "rate_limit_exceeded", statusCode: 429 } })],
    ["in error", async () => ({ data: null, error: { name: "application_error", statusCode: 500 } })],
    ["silent", async () => { throw new Error("no answer"); }],
  ];

  it.each((["receipt", "warning", "paused"] as const).flatMap((kind) => refusals.map(([state, answer]) => [kind, state, answer] as const)))(
    "a %s email goes out once on the second try when the mail service was %s and Stripe's link has changed", async (kind, _state, answer) => {
      const base = kind === "receipt" ? invoice : unpaid;
      const ports = inputs();
      const send = vi.fn(async (_mail: { text: string }, _key: string): Promise<{ data: { id: string } | null; error: unknown }> => ({ data: { id: "email_1" }, error: null })).mockImplementationOnce(answer);
      const readInvoice = vi.fn(async () => ({ ...base, hostedUrl: later })).mockResolvedValueOnce({ ...base, hostedUrl: first });
      const input = { ...ports, authorize: database(), send, readInvoice };
      await expect(deliverSubscriptionNotice({ ...notice, kind }, input)).rejects.toThrow();
      expect(ports.finish).not.toHaveBeenCalled();
      expect(await deliverSubscriptionNotice({ ...notice, kind }, input)).toBe("accepted");
      expect(send.mock.calls.map((call) => call[1])).toEqual(["hone-subscription/test", "hone-subscription/test"]);
      expect(send.mock.calls[1][0].text).toContain(later);
      expect(ports.finish).toHaveBeenCalledTimes(1);
    });

  it("a first email that arrived without an answer is never counted as sent and never sent twice", async () => {
    const ports = inputs();
    const arrived = new Map<string, string>();
    const send = vi.fn(async (mail: { text: string }, key: string): Promise<{ data: { id: string } | null; error: unknown }> => {
      const known = arrived.get(key);
      if (known !== undefined && known !== mail.text) return { data: null, error: { name: "invalid_idempotent_request", statusCode: 409 } };
      if (known === undefined) { arrived.set(key, mail.text); throw new Error("answer lost"); }
      return { data: { id: "email_1" }, error: null };
    });
    const readInvoice = vi.fn(async () => ({ ...invoice, hostedUrl: later })).mockResolvedValueOnce({ ...invoice, hostedUrl: first });
    const input = { ...ports, authorize: database(), send, readInvoice };
    await expect(deliverSubscriptionNotice(notice, input)).rejects.toThrow();
    expect(await deliverSubscriptionNotice(notice, input)).toBe("unclear");
    expect(arrived.size).toBe(1);
    expect(ports.finish).not.toHaveBeenCalled();
  });

  const cancelAt = "2026-12-25T17:00:00.000Z";
  it.each([
    ["only the read time", {}, { hostedUrl: later }, {}, true],
    ["no link any more", {}, { hostedUrl: null }, {}, false],
    ["a link to another host", {}, { hostedUrl: later.replace("invoice.stripe.com", "invoice.stripe.example.test") }, {}, false],
    ["a link to another invoice", {}, { hostedUrl: link("188533030", "zYxW9876", "_AnotherToken99") }, {}, false],
    ["a link to another account", {}, { hostedUrl: link("188533030", "zYxW9876", "_InvoiceToken123", "acct_1Other") }, {}, false],
    ["a live link instead of a test one", {}, { hostedUrl: link("188533030", "zYxW9876", "_InvoiceToken123", "acct_1Test", "live") }, {}, false],
    ["another part of the link", {}, { hostedUrl: later.replace("?s=ap", "?s=il") }, {}, false],
    ["the amount", {}, { hostedUrl: later, amountRemaining: 5000 }, {}, false],
    ["the recipient", { recipient: "other@example.test" }, { hostedUrl: later }, {}, false],
    ["the deadline", { deadline: "2026-12-05T15:30:00.000Z" }, { hostedUrl: later }, {}, false],
    ["the end date", { cancel_at: cancelAt }, { hostedUrl: later }, {}, false],
    ["the text", { kind: "paused" as const }, { hostedUrl: later }, {}, false],
    ["the sender", {}, { hostedUrl: later }, { from: "Other <billing@example.test>" }, false],
    ["the billing settings link", {}, { hostedUrl: later }, { billingUrl: billingUrl + "?studio=2" }, false],
  ] as const)("a second try that differs in %s", async (_what, noticeChange, invoiceChange, inputChange, allowed) => {
    const authorize = database();
    const refused = { ...inputs(), authorize, send: vi.fn(async () => ({ data: null, error: { name: "rate_limit_exceeded" } })), readInvoice: vi.fn(async () => ({ ...unpaid, hostedUrl: first })) };
    await expect(deliverSubscriptionNotice({ ...notice, kind: "warning" }, refused)).rejects.toThrow();
    const again = { ...inputs(), authorize, readInvoice: vi.fn(async () => ({ ...unpaid, ...invoiceChange }) as typeof unpaid), ...inputChange };
    expect(await deliverSubscriptionNotice({ ...notice, kind: "warning", ...noticeChange }, again)).toBe(allowed ? "accepted" : "skipped");
    expect(again.send).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });

  it.each([
    ["the plan and its price", { price: STUDIO_PRICE, amountPaid: 9900, total: 9900, subtotal: 9900 }],
    ["the invoice number", { number: "HONE-0043" }],
    ["the billing period", { period: { start: 1795611600, end: 1798290000 } }],
  ])("a second receipt that differs in %s is refused", async (_what, change) => {
    const authorize = database();
    const refused = { ...inputs(), authorize, send: vi.fn(async () => ({ data: null, error: { name: "rate_limit_exceeded" } })), readInvoice: vi.fn(async () => ({ ...invoice, hostedUrl: first })) };
    await expect(deliverSubscriptionNotice(notice, refused)).rejects.toThrow();
    const again = { ...inputs(), authorize, readInvoice: vi.fn(async () => ({ ...invoice, hostedUrl: later, ...change }) as typeof invoice) };
    expect(await deliverSubscriptionNotice(notice, again)).toBe("skipped");
    expect(again.send).not.toHaveBeenCalled();
  });
});

// Sam (6 Dec, #1878, 0430): the cancellation confirmation shows the paid-through date, and the payment-failed and paused emails
// stay consistent with an end-of-period cancellation (the seven-day unpaid rule still applies until the subscription ends).
describe("end-of-period cancellation emails", () => {
  const scheduled: Notice = {
    ...notice,
    kind: "cancel_scheduled",
    invoice_id: "5f2b0c1e-8a5d-4c1b-9d3e-2a7f6b1c0d9e",
    deadline: "2026-12-25T17:00:00.000Z",
    cancel_at: "2026-12-25T17:00:00.000Z",
    plan: "studio",
  };

  it("confirms the cancellation with the paid-through date and the undo, without reading any invoice", async () => {
    const mail = subscriptionEmail(scheduled, null, ENV_ON, billingUrl, from)!;
    expect(mail.subject).toBe("[Test] Your Hone subscription ends on Dec 25, 2026");
    expect(mail.text).toContain("You canceled your Hone Studio subscription. It stays active until Dec 25, 2026, and your whole team keeps access until then.");
    expect(mail.text).toContain("No further renewals will be charged.");
    expect(mail.text).toContain("undo the cancellation in Settings → Subscription before Dec 25, 2026");
    expect(mail.text).toContain("After Dec 25, 2026, new bookings and new charts stop. You can still view, edit and export your records, chart visits booked before then, and download your invoices.");
    expect(mail.text).toContain("Manage subscription: " + billingUrl);
    expect(mail.text).not.toMatch(/paused|immediately/i);
    const ports = inputs();
    expect(await deliverSubscriptionNotice(scheduled, ports)).toBe("accepted");
    expect(ports.readInvoice).not.toHaveBeenCalled();
    expect(ports.send).toHaveBeenCalledWith(expect.objectContaining({ subject: mail.subject }), "hone-subscription/" + scheduled.id);
  });

  it("a payment-failed or paused email during a scheduled cancellation also states the end date", () => {
    for (const kind of ["warning", "paused"] as const) {
      const mail = subscriptionEmail({ ...notice, kind, cancel_at: "2026-12-25T17:00:00.000Z" }, unpaid, ENV_ON, billingUrl, from)!;
      expect(mail.text).toContain("Your subscription is still scheduled to end on Dec 25, 2026.");
      expect(mail.text).toContain("Pay invoice");
    }
    const plain = subscriptionEmail({ ...notice, kind: "warning" }, unpaid, ENV_ON, billingUrl, from)!;
    expect(plain.text).not.toContain("scheduled to end");
  });
});

// HON-204 (launch): a live invoice was refused outright, so with live billing no receipt, renewal, overdue or pause email
// could ever go out. The live-billing decision is the billing account's key mode (HONE_BILLING_STRIPE_SECRET_KEY, sk_live_
// or sk_test_), the same signal the billing client reads (lib/subscriptions/billing-mode.ts); no new setting. An invoice is accepted only when its
// mode matches that decision, and every exact invoice, customer and subscription check stays.
describe("live and test-mode invoices follow the billing key's mode", () => {
  const LIVE = { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_unit" };
  const TEST = { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit" };
  const live = { ...invoice, live: true };

  it("live invoice and live billing on: the owner's receipt is produced, without any test or sandbox wording", () => {
    const mail = subscriptionEmail({ ...notice, deadline: null }, live, LIVE, billingUrl, from)!;
    expect(mail.to).toBe(notice.recipient);
    expect(mail.subject).toBe("Your Hone subscription receipt");
    expect(mail.text + mail.html).not.toMatch(/\[Test\]|Sandbox|No real payment/);
  });

  it.each(["receipt", "warning", "paused"] as const)("live billing on: a live %s notice is sent once", async (kind) => {
    const input = { ...inputs(), env: LIVE, readInvoice: vi.fn(async () => (kind === "receipt" ? live : { ...unpaid, live: true })) };
    expect(await deliverSubscriptionNotice({ ...notice, kind }, input)).toBe("accepted");
    expect(input.send).toHaveBeenCalledTimes(1);
  });

  it("live billing on: a cancellation confirmation carries no test wording", () => {
    const mail = subscriptionEmail({ ...notice, kind: "cancel_scheduled", cancel_at: "2027-01-01T00:00:00Z" } as Notice, null, LIVE, billingUrl, from)!;
    expect(mail.subject).not.toMatch(/\[Test\]/);
    expect(mail.text).not.toMatch(/Sandbox/);
  });

  it.each([
    ["a live invoice while live billing is off (test key)", live, TEST],
    ["a live invoice with no billing key", live, { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: undefined }],
    ["a test-mode invoice while live billing is on (production)", invoice, LIVE],
  ])("%s is refused and nothing is sent", async (_label, inv, env) => {
    const refused = /Unexpected billing invoice|must be a Stripe server key/;
    expect(() => subscriptionEmail(notice, inv, env, billingUrl, from)).toThrow(refused);
    const input = { ...inputs(), env, readInvoice: vi.fn(async () => inv) };
    await expect(deliverSubscriptionNotice(notice, input)).rejects.toThrow(refused);
    expect(input.authorize).not.toHaveBeenCalled();
    expect(input.send).not.toHaveBeenCalled();
  });

  it.each([
    ["invoice", { id: "in_other" }],
    ["customer", { customer: "cus_other" }],
    ["subscription", { subscription: "sub_other" }],
  ])("live billing on: a live invoice with another %s is still refused", (_label, change) => {
    expect(() => subscriptionEmail(notice, { ...live, ...change }, LIVE, billingUrl, from)).toThrow("Unexpected billing invoice");
  });

  it("test mode output is unchanged: the [Test] subject and the sandbox line stay", () => {
    const mail = subscriptionEmail({ ...notice, deadline: null }, invoice, TEST, billingUrl, from)!;
    expect(mail.subject).toBe("[Test] Your Hone subscription receipt");
    expect(mail.text.endsWith("\n\nSandbox billing email. No real payment was taken.")).toBe(true);
  });
});

// Stripe cancels the subscription itself once its payment retries are exhausted (cancellation_details.reason
// 'payment_failed'). The owner gets one email with the reason, the date it took effect, what stops and what stays, and
// how to restart. Its deadline is the date Hone recorded the cancellation, which is when the lock began.
describe("subscription canceled by Stripe after failed payments", () => {
  const ended: Notice = {
    ...notice,
    kind: "payment_canceled",
    invoice_id: "sub_1",
    deadline: "2026-12-20T15:00:00.000Z",
    plan: "solo",
  };

  it("states the reason, the effective date, what stops, what stays and how to restart, without reading any invoice", async () => {
    const mail = subscriptionEmail(ended, null, ENV_ON, billingUrl, from)!;
    expect(mail.to).toBe(notice.recipient);
    expect(mail.subject).toBe("[Test] Your Hone subscription was canceled");
    const lines = mail.text.split("\n");
    expect(lines).toEqual(expect.arrayContaining([
      "Your Hone Solo subscription was canceled on Dec 20, 2026 because we couldn’t collect your subscription payment after several attempts.",
      "New bookings and new charts are paused. You can still finish charts you already started, and chart visits booked before the pause.",
      "Your existing records stay in Hone: you can still view, edit and export them, and Settings → Subscription stays available.",
      "To reactivate, open Settings → Subscription and choose Restart. Your studio, team, appointments and records are kept.",
      "Restart subscription: " + billingUrl,
    ]));
    for (const line of lines.slice(2, 6)) expect(mail.html).toContain(line);
    expect(mail.html).toContain('href="' + billingUrl + '"');
    expect(mail.text).not.toMatch(/You canceled|undo/i);
    const ports = inputs();
    expect(await deliverSubscriptionNotice(ended, ports)).toBe("accepted");
    expect(ports.readInvoice).not.toHaveBeenCalled();
    expect(ports.send).toHaveBeenCalledTimes(1);
    expect(ports.send).toHaveBeenCalledWith(expect.objectContaining({ subject: mail.subject, to: notice.recipient }), "hone-subscription/" + ended.id);
  });

  it("names the date in the studio's time zone and omits an unknown plan", () => {
    const late = { ...ended, deadline: "2026-12-21T03:00:00.000Z", plan: null };
    expect(subscriptionEmail(late, null, ENV_ON, billingUrl, from)!.text).toContain(
      "Your Hone subscription was canceled on Dec 20, 2026 because",
    );
    expect(subscriptionEmail({ ...late, timezone: null }, null, ENV_ON, billingUrl, from)!.text).toContain("canceled on Dec 21, 2026");
  });

  it("refuses to render without the cancellation date, so nothing is sent", async () => {
    expect(() => subscriptionEmail({ ...ended, deadline: null }, null, ENV_ON, billingUrl, from)).toThrow("Cancellation date unavailable");
    const ports = inputs();
    await expect(deliverSubscriptionNotice({ ...ended, deadline: null }, ports)).rejects.toThrow();
    expect(ports.send).not.toHaveBeenCalled();
  });

  it("live billing on: carries no test wording", () => {
    const mail = subscriptionEmail(ended, null, { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_unit" }, billingUrl, from)!;
    expect(mail.subject).toBe("Your Hone subscription was canceled");
    expect(mail.text + mail.html).not.toMatch(/\[Test\]|Sandbox|No real payment/);
  });
});

describe("a receipt for an invoice that a credit paid", () => {
  const taxed = { ...invoice, tax: 637, total: 5537 };
  const lines = (over: Partial<typeof invoice>) => subscriptionEmail(notice, { ...taxed, ...over }, ENV_ON, billingUrl, from)!.text.split("\n");

  it("says that the credit paid it and that the card was not charged, when it paid all", () => {
    const told = lines({ credit: 5537, amountPaid: 0 });
    expect(told).toEqual(expect.arrayContaining([
      "Your credit with Hone paid for Hone Solo. Your card was not charged.",
      "Subtotal: $49.00 USD", "Tax: $6.37 USD", "Total: $55.37 USD", "Credit used: $55.37 USD", "Amount paid: $0.00 USD",
    ]));
    expect(told.join(" ")).not.toContain("We received your payment");
  });

  it("shows the credit between the total and the amount paid, when it paid a part", () => {
    const told = lines({ credit: 1000, amountPaid: 4537 });
    expect(told).toContain("We received your payment of $45.37 USD for Hone Solo.");
    const at = told.indexOf("Total: $55.37 USD");
    expect(told.slice(at, at + 3)).toEqual(["Total: $55.37 USD", "Credit used: $10.00 USD", "Amount paid: $45.37 USD"]);
  });

  it("shows an amount owed from before that was added to the payment", () => {
    expect(lines({ credit: -500, amountPaid: 6037 })).toEqual(expect.arrayContaining(["Earlier balance: $5.00 USD", "Amount paid: $60.37 USD"]));
  });

  it("says nothing about credit when there was none, and is refused when nothing paid the invoice", () => {
    expect(lines({ amountPaid: 5537 }).join(" ")).not.toMatch(/credit|balance/i);
    expect(() => lines({ amountPaid: 0 })).toThrow("Paid invoice unavailable");
  });
});

describe("the emails about tax", () => {
  const start: Notice = { ...notice, kind: "tax_start", invoice_id: "renewal:1:CA-BC/pst,CA/gst", deadline: "2027-01-24T03:00:00.000Z", plan: "solo" };
  const address: Notice = { ...start, kind: "tax_address" };

  it("says before the first charge with tax what it will be, in the studio's date, with Stripe's own amounts", async () => {
    const ports = inputs();
    expect(await deliverSubscriptionNotice(start, ports)).toBe("accepted");
    expect(ports.readNext).toHaveBeenCalledWith("sub_1");
    expect(ports.readInvoice).not.toHaveBeenCalled();
    const [mail, key] = ports.send.mock.calls[0] as unknown as [{ to: string; subject: string; text: string; html: string }, string];
    expect([mail.to, mail.subject, key]).toEqual([notice.recipient, "[Test] Your next Hone payment will include GST and PST", "hone-subscription/test"]);
    const lines = mail.text.split("\n");
    expect(lines).toEqual(expect.arrayContaining([
      "From your next payment on Jan 23, 2027, GST and PST are added to your Hone Solo subscription.",
      "The price of your plan stays the same. The tax comes from the billing address on your account.",
      "Subtotal: $49.00 USD",
      "Expected GST: $2.45 USD",
      "Expected PST: $3.43 USD",
      "Expected total: $54.88 USD",
      "Your receipt will show the final amounts. If your billing address is wrong or you have a tax ID, please correct it before Jan 23, 2027.",
      "Check billing details: " + billingUrl,
    ]));
  });

  const sentFor = async (invoice_id: string, taxes = next.taxes) => {
    const ports = { ...inputs(), readNext: vi.fn(async () => ({ ...next, taxes })) };
    expect(await deliverSubscriptionNotice({ ...start, invoice_id }, ports)).toBe("accepted");
    return (ports.send.mock.calls[0] as unknown as [{ subject: string; text: string }])[0];
  };

  it("names only the tax that is new, and shows what both will be", async () => {
    const mail = await sentFor("renewal:1:CA-BC/pst");
    expect(mail.subject).toBe("[Test] Your next Hone payment will include PST");
    expect(mail.text).toContain("From your next payment on Jan 23, 2027, PST is added to your Hone Solo subscription.");
    expect(mail.text).toContain("Expected GST: $2.45 USD\nExpected PST: $3.43 USD\nExpected total: $54.88 USD");
  });

  it("adds up the parts of one sales tax and writes it as a word", async () => {
    const mail = await sentFor("renewal:1:US-NY/sales_tax", [taxLine(196, "US-NY/sales_tax"), taxLine(239, "US-NY/sales_tax"), taxLine(0, "US-NY/service_tax")]);
    expect(mail.subject).toBe("[Test] Your next Hone payment will include sales tax");
    expect(mail.text.match(/Expected .*/g)).toEqual(["Expected sales tax: $4.35 USD", "Expected total: $54.88 USD"]);
  });

  it.each([["no tax", []], ["only the tax the owner pays already", [taxLine(245, "CA/gst"), taxLine(0, "CA-BC/pst")]]])("becomes the plain renewal email once Stripe expects %s", async (_what, taxes) => {
    const ports = { ...inputs(), readNext: vi.fn(async () => ({ ...next, taxes })) };
    expect(await deliverSubscriptionNotice({ ...start, invoice_id: "renewal:1:CA-BC/pst" }, ports)).toBe("accepted");
    expect(ports.send).toHaveBeenCalledTimes(1);
    expect(ports.send).toHaveBeenCalledWith(expect.objectContaining({ subject: "[Test] Your Hone subscription renews on Jan 23, 2027" }), "hone-subscription/" + start.id);
  });

  it.each([["customer", { customer: "cus_2" }], ["subscription", { subscription: "sub_2" }], ["mode", { live: true }]])(
    "is refused when the next invoice is another %s", async (_what, over) => {
      const ports = { ...inputs(), readNext: vi.fn(async () => ({ ...next, ...over })) };
      await expect(deliverSubscriptionNotice(start, ports)).rejects.toThrow("Unexpected next invoice");
      expect(ports.send).not.toHaveBeenCalled();
    });

  it("goes out on the second try with the newer amounts when the mail service was away", async () => {
    const ports = inputs();
    const send = vi.fn(async (_mail: { text: string }): Promise<{ data: { id: string } | null; error: unknown }> => ({ data: { id: "email_1" }, error: null }))
      .mockImplementationOnce(async () => ({ data: null, error: { name: "application_error", statusCode: 500 } }));
    const readNext = vi.fn(async () => ({ ...next, taxes: [...next.taxes, taxLine(49, "CA-BC/levy")], total: 5537 })).mockResolvedValueOnce(next);
    const input = { ...ports, authorize: database(), send, readNext };
    await expect(deliverSubscriptionNotice(start, input)).rejects.toThrow();
    expect(await deliverSubscriptionNotice(start, input)).toBe("accepted");
    expect(send.mock.calls[1][0].text).toContain("Expected total: $55.37 USD");
  });

  it("asks for the billing address without a word about a failed payment or a pause", async () => {
    const ports = inputs();
    expect(await deliverSubscriptionNotice(address, ports)).toBe("accepted");
    expect([ports.readNext.mock.calls, ports.readInvoice.mock.calls]).toEqual([[], []]);
    const mail = subscriptionEmail(address, null, ENV_ON, billingUrl, from)!;
    expect(mail.subject).toBe("[Test] Please check your Hone billing address");
    expect(mail.text.split("\n")).toEqual(expect.arrayContaining([
      "The billing address for your Hone subscription is missing or incomplete, so we can’t work out the tax on your payments.",
      "Please correct it before your next payment on Jan 23, 2027.",
      "Your studio stays open. Nothing is paused.",
      "Correct billing address: " + billingUrl,
    ]));
    expect(mail.text).not.toMatch(/failed|overdue|couldn’t collect/i);
  });

  it("does not ask for an address that was corrected while the email waited", async () => {
    const ports = { ...inputs(), hasTaxPlace: vi.fn(async () => true) };
    expect(await deliverSubscriptionNotice(address, ports)).toBe("skipped");
    expect(ports.hasTaxPlace).toHaveBeenCalledWith("cus_1");
    expect([ports.authorize.mock.calls, ports.send.mock.calls]).toEqual([[], []]);
  });

  it("waits, and sends nothing, while Stripe cannot say whether the address is good", async () => {
    const ports = { ...inputs(), hasTaxPlace: vi.fn(async (): Promise<boolean> => { throw new Error("Stripe is away"); }) };
    await expect(deliverSubscriptionNotice(address, ports)).rejects.toThrow("Stripe is away");
    expect(ports.send).not.toHaveBeenCalled();
  });

  it("neither is written without the renewal date", () => {
    expect(() => subscriptionEmail({ ...address, deadline: null }, null, ENV_ON, billingUrl, from)).toThrow("Renewal date unavailable");
    expect(() => firstTaxEmail({ ...start, deadline: null }, next, null, ENV_ON, billingUrl, from)).toThrow("Unexpected next invoice");
  });
});

describe("the email before a renewal", () => {
  const renews: Notice = { ...notice, kind: "renewal", invoice_id: "renewal:1", deadline: "2027-01-23T15:00:00.000Z", plan: "studio" };
  const ontario = { ...next, subtotal: 9900, taxes: [taxLine(1287, "CA/hst")], total: 11187, due: 11187 };
  const write = (card: { last4: string; expires: string } | null, over = {}) => renewalEmail(renews, { ...ontario, ...over }, card, ENV_ON, billingUrl, from);

  it("says the day, the expected amounts, that it renews by itself and how to stop it", () => {
    const mail = write({ last4: "4242", expires: "12/2031" });
    expect(mail.subject).toBe("[Test] Your Hone subscription renews on Jan 23, 2027");
    expect(mail.text.split("\n")).toEqual(expect.arrayContaining([
      "Your Hone Studio subscription renews on Jan 23, 2027. The payment is taken from your saved payment method.",
      "Subtotal: $99.00 USD", "Expected tax: $12.87 USD", "Expected total: $111.87 USD",
      "Your plan renews automatically every month until you cancel. To stop this payment, cancel before Jan 23, 2027 in Settings, Subscription. You keep access until that day.",
      "Manage subscription: " + billingUrl,
    ]));
    expect(mail.text).not.toMatch(/card ending|balance/);
  });

  it("shows no tax as zero, and what a balance leaves to pay", () => {
    expect(write(null, { taxes: [], total: 9900, due: 9900 }).text).toContain("Expected tax: $0.00 USD");
    expect(write(null, { due: 6187 }).text).toContain("Expected payment after your balance with Hone: $61.87 USD");
  });

  it.each([["12/2026", true], ["01/2027", false], ["02/2027", false]])("a card that is good until %s: asks for a new one is %s", (expires, asks) => {
    const mail = write({ last4: "4242", expires });
    expect(mail.subject).toBe(asks ? "[Test] Please update your card before Jan 23, 2027" : "[Test] Your Hone subscription renews on Jan 23, 2027");
    expect(mail.text.includes("Your saved card ending in 4242 expires before this payment. Please update it before Jan 23, 2027.")).toBe(asks);
  });

  it("goes out once on the second try, also when the amount and the card changed meanwhile", async () => {
    const send = vi.fn(async (_mail: { text: string }): Promise<{ data: { id: string } | null; error: unknown }> => ({ data: { id: "email_1" }, error: null }))
      .mockImplementationOnce(async () => ({ data: null, error: { name: "application_error" } }));
    const readNext = vi.fn(async () => ({ ...ontario, due: 5000 })).mockResolvedValueOnce(ontario);
    const readCard = vi.fn(async (): Promise<{ last4: string; expires: string } | null> => ({ last4: "4444", expires: "12/2026" })).mockResolvedValueOnce(null);
    const input = { ...inputs(), authorize: database(), send, readNext, readCard };
    await expect(deliverSubscriptionNotice(renews, input)).rejects.toThrow();
    expect(await deliverSubscriptionNotice(renews, input)).toBe("accepted");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("the email about a new tax carries the same facts, because it stands in for this one", () => {
    const mail = firstTaxEmail({ ...renews, kind: "tax_start", invoice_id: "renewal:1:CA/hst" }, ontario, { last4: "4242", expires: "12/2026" }, ENV_ON, billingUrl, from)!;
    expect(mail.text).toContain("To stop this payment, cancel before Jan 23, 2027");
    expect(mail.text).toContain("Your saved card ending in 4242 expires before this payment.");
  });
});

describe("one receipt, and it says what kind of payment it was", () => {
  const paid = (over: object, deadline: string | null = null) => subscriptionEmail({ ...notice, deadline }, { ...invoice, ...over }, ENV_ON, billingUrl, from)!;
  const OPEN = "New bookings and chart entries open again, unless another invoice is still unpaid.";

  it.each([
    ["the first payment confirms the subscription", { first: true }, null, "Your Hone subscription is active"],
    ["a restart confirms it again", { first: true, restart: true }, null, "Your Hone subscription is active again"],
    ["an ordinary renewal is a receipt", {}, null, "Your Hone subscription receipt"],
    ["a payment that failed before is a recovery", {}, "2026-12-30T15:30:00.000Z", "Your Hone payment went through"],
  ])("%s", (_what, over, deadline, subject) => {
    const mail = paid(over, deadline);
    expect(mail.subject).toBe("[Test] " + subject);
    expect(mail.text).toContain("Invoice HONE-0042");
    expect(mail.text.includes("This pays the invoice that could not be collected before.")).toBe(deadline !== null);
  });

  it("speaks of opening again only when the pause had begun", () => {
    const at = (offset: number) => new Date(invoice.paidAt * 1000 + offset).toISOString();
    expect(paid({}, at(1000)).text).not.toContain(OPEN);
    expect(paid({}, at(-1000)).text).toContain(OPEN);
  });

  it("a failure Hone hears of only after the first try does not block the receipt", async () => {
    const authorize = database();
    const refused = { ...inputs(), authorize, send: vi.fn(async () => ({ data: null, error: { name: "rate_limit_exceeded" } })) };
    await expect(deliverSubscriptionNotice({ ...notice, deadline: null }, refused)).rejects.toThrow();
    expect(await deliverSubscriptionNotice(notice, { ...inputs(), authorize })).toBe("accepted");
  });
});

describe("the email about a new price", () => {
  const told: Notice = { ...notice, kind: "price_change", invoice_id: "price:2027-03-01:4900:5900", deadline: "2027-03-01T00:00:00.000Z", plan: "solo", timezone: "America/Los_Angeles" };

  it("keeps the words the owner of Hone approved on 25 December 2026, to the letter", async () => {
    const ports = inputs();
    await deliverSubscriptionNotice(told, ports);
    const mail = (ports.send.mock.calls as unknown as Array<[{ subject: string; text: string; html: string }]>)[0][0];
    const title = "The price of your Hone Solo subscription changes on Mar 1, 2027";
    expect(mail.subject).toBe("[Test] " + title);
    const words = [
      "We are changing the price of your Hone Solo subscription. The new price applies from your first renewal on or after Mar 1, 2027.",
      "Price now: $49.00 USD a month, plus applicable taxes.",
      "Price from your first renewal on or after Mar 1, 2027: $59.00 USD a month, plus applicable taxes.",
      "Every renewal before Mar 1, 2027 stays at the price you pay now.",
      "You do not need to do anything to keep your subscription. It renews automatically every month until you cancel.",
      "If you do not agree to the new price, cancel before that renewal in Settings, Subscription. You keep access until the end of the month you paid for.",
    ];
    expect(mail.text.split("\n")).toEqual([
      title, "", ...words, "",
      "Manage subscription: https://hone.example.test/settings/subscription", "Billing settings: https://hone.example.test/settings/subscription", "",
      "Sandbox billing email. No real payment was taken.",
    ]);
    for (const line of [title, ...words]) expect(mail.html).toContain(line);
  });

  it("says both prices, the day, that nothing is needed and how to say no", async () => {
    const ports = inputs();
    expect(await deliverSubscriptionNotice(told, ports)).toBe("accepted");
    const mail = (ports.send.mock.calls as unknown as Array<[{ subject: string; text: string }]>)[0][0];
    expect(mail.subject).toBe("[Test] The price of your Hone Solo subscription changes on Mar 1, 2027");
    expect(mail.text.split("\n")).toEqual(expect.arrayContaining([
      "We are changing the price of your Hone Solo subscription. The new price applies from your first renewal on or after Mar 1, 2027.",
      "Price now: $49.00 USD a month, plus applicable taxes.",
      "Price from your first renewal on or after Mar 1, 2027: $59.00 USD a month, plus applicable taxes.",
      "Every renewal before Mar 1, 2027 stays at the price you pay now.",
      "If you do not agree to the new price, cancel before that renewal in Settings, Subscription. You keep access until the end of the month you paid for.",
    ]));
  });

  it.each([["another price", { subtotal: 9900, total: 9900, taxes: [] }], ["a discount", { total: 688 }]])("never goes to a studio with %s", async (_, change) => {
    const ports = { ...inputs(), readNext: vi.fn(async () => ({ ...next, ...change })) };
    await expect(deliverSubscriptionNotice(told, ports)).rejects.toThrow("does not pay the old price");
    expect(ports.send).not.toHaveBeenCalled();
  });
});
