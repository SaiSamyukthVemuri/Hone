import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatBillingDeadline } from "@/lib/subscriptions/billing-deadline";
import { subscriptionEmail, type Notice } from "@/lib/subscriptions/notice-email";
import { ENV_ON, SOLO_PRICE } from "./helpers/fake-billing-client";

// HON-89 (Sam, 7 Dec): the owner banner shows the renewal deadline exactly as the payment-failed email and Settings,
// Subscription do: the same deadline field, the same formatter and the studio's time zone. The Settings page half is in
// tests/app/settings/subscription-cancel-period-end.test.ts, pinned to the same DEADLINE and SHOWN text.
export const DEADLINE = "2026-12-14T19:40:00Z";
export const ZONE = "America/Toronto";
export const SHOWN = "Dec 14, 2026, 2:40 PM EST";

const S = vi.hoisted(() => ({ billing: null as Record<string, unknown> | null }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/subscriptions/owner-billing", () => ({ readOwnerBilling: async () => ({ billing: S.billing, error: false }) }));
import { OwnerBillingNotice } from "@/lib/subscriptions/OwnerBillingNotice";

beforeEach(() => vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true"));
afterEach(() => vi.unstubAllEnvs());

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
const banner = async (timeZone: string | null) => {
  S.billing = { plan: "solo", status: "past_due", change_id: null, pending: null, canceled_at: null, deadline: DEADLINE, overdue: true };
  return text(renderToStaticMarkup((await OwnerBillingNotice({ studioId: "s1", timeZone })) ?? createElement(Fragment)));
};
const email = (kind: "warning" | "paused", timezone: string | null) => {
  const notice: Notice = {
    id: "n1", lease: "l1", kind, invoice_id: "in_1", customer_id: "cus_1", subscription_id: "sub_1",
    recipient: "owner@example.test", timezone, deadline: DEADLINE,
  };
  const invoice = {
    id: "in_1", customer: "cus_1", subscription: "sub_1", live: false, status: "open" as const, number: "HONE-0042",
    currency: "usd", amountPaid: 0, total: 4900, subtotal: 4900, tax: 0, amountRemaining: 4900, paidAt: null,
    price: SOLO_PRICE, period: { start: 1795611600, end: 1798203600 }, hostedUrl: "https://invoice.stripe.com/i/example",
  };
  const mail = subscriptionEmail(notice, invoice as never, ENV_ON, "https://hone.example.test/settings/subscription", "Hone <billing@example.test>");
  return mail!.text;
};

it("formats the deadline in the studio's time zone, with the date, the time and the zone", () => {
  expect(formatBillingDeadline(DEADLINE, ZONE)).toBe(SHOWN);
  expect(formatBillingDeadline(DEADLINE, null)).toBe("Dec 14, 2026, 7:40 PM UTC");
});

it("the banner names the deadline as the payment-failed and paused emails do", async () => {
  const shown = await banner(ZONE);
  expect(shown).toContain(`Your Hone renewal payment failed. Pay before ${SHOWN} to keep new bookings and chart entries available.`);
  expect(shown).not.toContain("seven-day grace period");
  expect(email("warning", ZONE)).toContain(`Your seven-day grace period ends on ${SHOWN}.`);
  expect(email("paused", ZONE)).toContain(`Your seven-day grace period ended on ${SHOWN}`);
});

it("a studio with no time zone reads UTC on the banner and in the email alike", async () => {
  const utc = "Dec 14, 2026, 7:40 PM UTC";
  expect(await banner(null)).toContain(`Pay before ${utc}`);
  expect(email("warning", null)).toContain(`ends on ${utc}.`);
});
