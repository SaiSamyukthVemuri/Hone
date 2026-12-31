import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Studio } from "@/lib/types/database";
import type Stripe from "stripe";
import { readPaymentRecovery } from "@/lib/subscriptions/billing-overview";

// A failed Hone renewal: the owner sees what is owed, Stripe's next attempt, what still works and one main action.
// Stripe does the retries. Hone only reads the date Stripe gives.

const h = vi.hoisted(() => ({
  rpc: vi.fn(), ids: vi.fn(), actor: vi.fn(), profile: vi.fn(), invoices: vi.fn(), recovery: vi.fn(), portal: vi.fn(), invoice: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: h.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "owner-1" } } }) },
  rpc: (fn: string, args: unknown) => h.rpc(fn, args),
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: (fn: string, args: unknown) => h.ids(fn, args) }) }));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({ billingProfile: h.profile, billingInvoices: h.invoices, canEditTaxDetails: async () => false,
    paymentRecovery: h.recovery, ownerPortal: h.portal, readNoticeInvoice: h.invoice }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error("redirect " + url); },
  notFound: () => { throw new Error("404"); },
  useRouter: () => ({ refresh: vi.fn() }),
}));

import SubscriptionPage from "@/app/(app)/settings/subscription/page";
import { payOutstandingInvoice, updateBillingCard } from "@/app/(app)/settings/subscription/actions";

const NOW = new Date("2026-12-10T15:00:00Z");
const RETRY = Date.parse("2026-12-13T02:30:00Z") / 1000;
const studio = { id: "studio-1", name: "Example Studio", timezone: "America/Toronto" } as Studio;
const pastDue = { plan: "solo", status: "past_due", overdue: true, deadline: "2026-12-14T19:40:00Z", change_id: null, pending: null, cancel_at: null, canceled_at: null };
const due = { state: "due", amount: 4900, currency: "usd", nextAttempt: RETRY };
let status: Record<string, unknown> = pastDue;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  status = pastDue;
  // New purchases are off everywhere in this file. Studios that already pay keep their billing page.
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
  vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", "");
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  vi.stubEnv("HONE_BILLING_PORTAL_CONFIGURATION", "bpc_test");
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.example.test");
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  h.actor.mockResolvedValue({ studio, practitioner: { role: "owner" } });
  h.rpc.mockImplementation(async (fn: string) => ({ data: fn === "my_hone_billing_status" ? status : null, error: null }));
  h.ids.mockResolvedValue({ data: { customer: "cus_1", subscription: "sub_1", invoice: "in_1" }, error: null });
  h.profile.mockResolvedValue({ hasMethod: true, card: { brand: "visa", last4: "4242", expires: "12/2030" }, taxIds: [], renews: null, ends: null });
  h.invoices.mockResolvedValue({ rows: [], next: null });
  h.recovery.mockResolvedValue(due);
  h.portal.mockResolvedValue("https://billing.stripe.com/p/session/test");
  h.invoice.mockResolvedValue({ live: false, id: "in_1", customer: "cus_1", subscription: "sub_1", status: "open", amountRemaining: 4900, hostedUrl: "https://invoice.stripe.com/i/example" });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const html = async (query = {}) => renderToStaticMarkup(await SubscriptionPage({ searchParams: Promise.resolve(query) }));
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const primaries = (markup: string) => [...markup.matchAll(/<(?:button|a)\b[^>]*class="[^"]*\bbg-accent\b[^"]*"[^>]*>([^<]*)/g)].map(m => m[1]);

describe("a failed renewal inside the seven days", () => {
  it("shows the amount, Stripe's next attempt in studio time, the deadline, the access kept and one main action", async () => {
    const markup = await html();
    const shown = text(markup);
    for (const part of ["We couldn’t collect your Hone payment", "$49.00 USD", "December 12, 2026",
      "Pay before Dec 14, 2026, 2:40 PM EST to keep new bookings and chart entries available.",
      "Everything works as usual until the payment deadline."]) expect(shown).toContain(part);
    expect(primaries(markup)).toEqual(["Pay outstanding invoice"]);
    expect(h.recovery).toHaveBeenCalledWith("cus_1", "sub_1", "in_1");
  });

  it("points to the card control", async () => {
    const markup = await html();
    expect(markup).toContain('href="#billing-payment"');
    expect(markup.match(/>Update card</g)).toHaveLength(1);
  });

  // Stripe's page for a new card says "Pay and save" while an attempt is planned and pays the open invoice (sandbox, 25 Dec 2026).
  it("says saving a new card pays while an attempt is planned, and that nothing charges it when none is planned", async () => {
    const planned = text(await html());
    expect(planned).toContain("Stripe takes this payment from it when you save it there.");
    expect(planned).not.toContain("does not pay this invoice by itself");
    h.recovery.mockResolvedValue({ ...due, nextAttempt: null });
    const none = text(await html());
    expect(none).toContain("A new card does not pay this invoice by itself.");
    expect(none).not.toContain("when you save it there");
    h.recovery.mockRejectedValue(new Error("unavailable"));
    expect(text(await html())).toContain("A new card may not pay this invoice by itself.");
  });

  it("says none is planned when Stripe gave no date, and never prints a past date", async () => {
    h.recovery.mockResolvedValue({ ...due, nextAttempt: null });
    expect(text(await html())).toContain("Next automatic attempt None planned");
    h.recovery.mockResolvedValue({ ...due, nextAttempt: NOW.getTime() / 1000 - 60 });
    const shown = text(await html());
    expect(shown).toContain("Next automatic attempt Due now");
    expect(shown).not.toContain("December 10, 2026");
  });

  it("when Stripe cannot be read, claims no amount and no attempt, and still lets the owner pay", async () => {
    h.recovery.mockRejectedValue(new Error("unavailable"));
    const markup = await html();
    const shown = text(markup);
    expect(shown).toContain("We can’t check the amount or the next attempt with Stripe right now.");
    expect(shown).not.toMatch(/None planned|\$0/);
    expect(shown).toContain("4242");
    expect(primaries(markup)).toEqual(["Pay outstanding invoice"]);
  });

  it("once Stripe has the money, stops asking for it while Hone catches up", async () => {
    h.recovery.mockResolvedValue({ state: "settled" });
    const markup = await html({ notice: "settling" });
    const shown = text(markup);
    expect(shown).toContain("Nothing is left to pay on this invoice");
    expect(shown).toContain("Check payment status");
    expect(shown).not.toMatch(/Pay outstanding invoice|Pay before|Check your invoice history for the latest payment/);
  });

  it("tells the owner when another invoice is unpaid too", async () => {
    const row = { id: "in_1", date: RETRY, total: 4900, currency: "usd", status: "open", pdf: null, hosted: null, payable: true, tax: 0, credited: 0 };
    h.invoices.mockResolvedValue({ rows: [row], next: null });
    expect(text(await html())).not.toContain("more than one unpaid invoice");
    h.invoices.mockResolvedValue({ rows: [{ ...row, id: "in_2" }, row], next: null });
    expect(text(await html())).toContain("You have more than one unpaid invoice.");
    h.invoices.mockResolvedValue({ rows: [{ ...row, id: "in_2", former: true }, row], next: null });
    expect(text(await html()), "one of an ended subscription does not count").not.toContain("more than one unpaid invoice");
  });
});

it("each invoice shows its tax and what was credited, and nothing extra without them", async () => {
  const paid = { id: "in_1", date: RETRY, total: 4900, currency: "usd", status: "paid", pdf: null, hosted: null, payable: false, tax: 0, credited: 0 };
  h.invoices.mockResolvedValue({ rows: [paid], next: null });
  expect(text(await html())).not.toMatch(/USD plus|credited|credit notes/);
  h.invoices.mockResolvedValue({ rows: [{ ...paid, total: 5537, tax: 637, credited: 5537 }], next: null });
  const shown = text(await html());
  expect(shown.match(/\$55\.37 USD ?\$49\.00 USD plus \$6\.37 USD tax ?\$55\.37 USD in credit notes/g)).toHaveLength(2);
});

it("after the seven days, says what stopped, what still works and how to resume", async () => {
  status = { ...pastDue, status: "paused", deadline: "2026-12-08T19:40:00Z" };
  const markup = await html();
  const shown = text(markup);
  for (const part of ["New bookings and new charts are paused", "Pay your overdue invoices to resume new bookings and chart entries.",
    "You can still view, edit and export your records, and chart visits booked before the pause."]) expect(shown).toContain(part);
  expect(shown).not.toContain("Everything works as usual");
  expect(primaries(markup)).toEqual(["Pay outstanding invoice"]);
});

// Hone clears a voided invoice only when a renewal created after it is paid, so the page must never promise an update on its own.
describe("the failed invoice was voided at Stripe", () => {
  const paused = { ...pastDue, status: "paused", deadline: "2026-12-08T19:40:00Z" };
  const newer = { id: "in_2", amount: 4900, currency: "usd", nextAttempt: null, hosted: "https://invoice.stripe.com/i/newer" };
  const row = { id: "in_2", date: RETRY, total: 4900, currency: "usd", status: "open", pdf: null, hosted: newer.hosted, payable: true, tax: 0, credited: 0 };
  const waiting = /Hone is updating|usually takes a minute|Check payment status/;

  it("with a newer unpaid invoice, paying that one is the main action", async () => {
    status = { ...paused, written_off: true };
    h.recovery.mockResolvedValue({ state: "void", newer });
    h.invoices.mockResolvedValue({ rows: [row], next: null });
    const markup = await html();
    const shown = text(markup);
    for (const part of ["New bookings and new charts are paused", "Your earlier unpaid invoice was voided.",
      "Pay the newer invoice to resume new bookings and chart entries.", "$49.00 USD", "None planned",
      "You can still view, edit and export your records"]) expect(shown).toContain(part);
    expect(shown).not.toMatch(waiting);
    expect(shown).not.toMatch(/more than one unpaid invoice|closed without payment/);
    expect(primaries(markup)).toEqual(["Pay outstanding invoice"]);
    expect(markup).toMatch(/<a href="https:\/\/invoice\.stripe\.com\/i\/newer" class="[^"]*bg-accent/);
    h.invoices.mockResolvedValue({ rows: [{ ...row, id: "in_3" }, row], next: null });
    expect(text(await html())).toContain("You have more than one unpaid invoice.");
    status = pastDue;
    expect(text(await html())).toContain("Pay the newer invoice before Dec 14, 2026, 2:40 PM EST to keep new bookings and chart entries available.");
  });

  it.each([
    ["a different customer", { customer: "cus_foreign" }],
    ["a different subscription", { parent: { subscription_details: { subscription: "sub_foreign" } } }],
    ["a different payment mode", { livemode: true }],
  ] as const)("preserves the known void when a later row belongs to %s", async (_case, mismatch) => {
    const original = {
      id: "in_1", customer: "cus_1", parent: { subscription_details: { subscription: "sub_1" } },
      livemode: false, status: "void", created: RETRY - 500, status_transitions: { voided_at: RETRY - 400 },
    };
    const recent = {
      ...original, id: "in_2", created: RETRY - 300, status: "paid", amount_remaining: 0,
      status_transitions: { paid_at: RETRY - 200 }, billing_reason: "subscription_cycle",
    };
    const unrelated = {
      ...recent, id: "in_other", status: "open", amount_remaining: 8107, currency: "usd",
      next_payment_attempt: null, hosted_invoice_url: "https://invoice.stripe.com/i/foreign", ...mismatch,
    };
    const stripe = { invoices: {
      retrieve: vi.fn().mockResolvedValue(original),
      list: vi.fn().mockResolvedValue({ data: [recent, unrelated], has_more: false }),
    } };
    h.recovery.mockImplementation((customer: string, subscription: string, invoice: string) =>
      readPaymentRecovery(stripe as unknown as Stripe, customer, subscription, invoice, false));
    for (const billing of [pastDue, paused]) {
      status = billing;
      const markup = await html();
      expect(stripe.invoices.list).toHaveBeenCalled();
      expect(primaries(markup)).toEqual(["Email Hone"]);
      expect(text(markup)).toContain("Your unpaid invoice was voided");
      expect(text(markup)).not.toMatch(waiting);
      expect(markup).not.toMatch(/Pay outstanding invoice|Amount due|foreign|in_other|81[.]07/);
    }
  });

  it("with nothing left to pay, says so and sends the owner to Hone", async () => {
    status = paused;
    h.recovery.mockResolvedValue({ state: "void", newer: null });
    const markup = await html();
    const shown = text(markup);
    for (const part of ["New bookings and new charts are paused", "Your unpaid invoice was voided, so there is nothing to pay on it.",
      "Email hello@hone.care so we can review your account.", "You can still view, edit and export your records"]) expect(shown).toContain(part);
    expect(shown).not.toMatch(waiting);
    expect(shown).not.toMatch(/Pay outstanding invoice|Amount due|Next automatic attempt|different card|can’t check/);
    expect(primaries(markup)).toEqual(["Email Hone"]);
    expect(markup).toContain('href="mailto:hello@hone.care"');
    status = pastDue;
    const open = text(await html());
    expect(open).toContain("New bookings and chart entries stay available until Dec 14, 2026, 2:40 PM EST.");
    expect(open).toContain("Everything works as usual until that date.");
    expect(open).not.toMatch(/payment deadline|Pay before/);
  });
});

describe("a studio that owes a payment is never told its team keeps access", () => {
  it.each(["past_due", "paused"])("%s, with and without a scheduled end", async (state) => {
    status = { ...pastDue, status: state, cancel_at: "2026-12-25T17:00:00Z" };
    const ending = text(await html());
    expect(ending).toContain("Your subscription ends on December 25, 2026.");
    expect(ending).not.toMatch(/whole team keeps access|full access for your whole team/);
    status = { ...pastDue, status: state };
    const open = text(await html());
    expect(open).toContain("Cancel to stop future renewals.");
    expect(open).toContain("Your subscription ends at the end of the current billing period.");
    expect(open).not.toMatch(/whole team keeps access|full access for your whole team/);
    h.profile.mockResolvedValue({ hasMethod: true, card: null, taxIds: [], renews: Date.parse("2026-12-25T17:00:00Z") / 1000, ends: null });
    expect(text(await html())).toContain("Your subscription ends on December 25, 2026. No further renewals are charged");
  });
});

it("a canceled studio with an old unpaid invoice has one main action: restart", async () => {
  status = { ...pastDue, status: "canceled", canceled_at: "2026-12-09T00:00:00Z" };
  const markup = await html();
  expect(primaries(markup)).toEqual(["Restart Solo, $49 USD/month"]);
  expect(text(markup)).toContain("Paying an old invoice does not reopen the studio. Restarting does.");
  expect(markup).toContain("Pay outstanding invoice");
  expect(h.recovery).not.toHaveBeenCalled();
});

it("a healthy subscription shows no recovery panel and asks Stripe nothing about one", async () => {
  status = { ...pastDue, status: "active", overdue: false, deadline: null };
  expect(await html()).not.toContain("billing-recovery");
  expect(h.recovery).not.toHaveBeenCalled();
});

it("with new purchases off, an owner can still pay and change the card, and other roles see no billing facts", async () => {
  await expect(payOutstandingInvoice(studio.id)).rejects.toThrow("redirect https://invoice.stripe.com/i/example");
  await expect(updateBillingCard(studio.id)).rejects.toThrow("redirect https://billing.stripe.com/");
  for (const role of ["practitioner", "receptionist"]) {
    h.actor.mockResolvedValue({ studio, practitioner: { role } });
    h.recovery.mockClear();
    expect(text(await html())).not.toMatch(/couldn’t collect|49\.00|Next automatic attempt/);
    expect(h.recovery).not.toHaveBeenCalled();
  }
});
