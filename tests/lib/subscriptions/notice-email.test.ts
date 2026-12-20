import { describe, expect, it, vi } from "vitest";
import {
  deliverSubscriptionNotice,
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
  total: 4900,
  subtotal: 4900,
  tax: 0,
  amountRemaining: 0,
  paidAt: 1795611600,
  price: SOLO_PRICE,
  period: { start: 1795611600, end: 1798203600 },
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
const inputs = () => ({
  env: ENV_ON,
  readInvoice: vi.fn(async () => invoice),
  authorize: vi.fn(async () => true),
  finish: vi.fn(async () => true),
  send: vi.fn(async () => ({ data: { id: "email_1" }, error: null })),
  billingUrl,
  from,
});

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
      "3.50",
      ((base + 350) / 100).toFixed(2),
      invoice.hostedUrl,
      "download PDFs",
      billingUrl,
    ])
      expect(result.text).toContain(value);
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
        kind === "warning" ? "keep using Hone" : "view your records",
      );
      expect(mail.text).toContain("Pay invoice");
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
    expect(() => subscriptionEmail(notice, invoice, { ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_fixture" }, billingUrl, from)).toThrow();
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
    const mail = subscriptionEmail(notice, live, LIVE, billingUrl, from)!;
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
    const refused = /Unexpected billing invoice|must be a Stripe secret key/;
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
    const mail = subscriptionEmail(notice, invoice, TEST, billingUrl, from)!;
    expect(mail.subject).toBe("[Test] Your Hone subscription receipt");
    expect(mail.text.endsWith("\n\nSandbox billing email. No real payment was taken.")).toBe(true);
  });
});
