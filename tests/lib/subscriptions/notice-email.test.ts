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
  // The deadline is failed_at + 168 hours in the database (tests/db/paid-studio-signup.db.test.ts pins that). This pins how
  // the email shows it in the studio's confirmed zone when the seven days cross the 14 March 2027 spring-forward: New York
  // shows 11:00 AM for a 10:00 AM failure, Vancouver (UTC-7 all year from November 2026) keeps 10:00 AM. The exact 168 hours
  // stay (OPS, 16 Dec); the zone abbreviation tells the owner which clock the deadline is in.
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
  it("refuses another account, subscription or invoice and live data", () => {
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
