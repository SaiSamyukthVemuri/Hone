import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Studio } from "@/lib/types/database";

// Sam (6 Dec, #1878): Settings > Subscription. Cancel is a red destructive action that takes effect at the END of the paid
// period; the team keeps access until then; the exact end date is shown; the owner can undo it before that date. Migration 0430.

const h = vi.hoisted(() => ({ rpc: vi.fn(), ids: vi.fn(), actor: vi.fn(), process: vi.fn(), profile: vi.fn(), consent: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: h.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "owner-1" } } }) },
  rpc: (fn: string, args: unknown) => h.rpc(fn, args),
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc: (fn: string, args: unknown) => fn === "record_hone_plan_change_consent" ? h.consent(args) : h.ids(fn, args),
}) }));
vi.mock("@/lib/subscriptions/subscription-change", () => ({ processSubscriptionChange: h.process }));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({ billingProfile: h.profile, billingInvoices: async () => ({ rows: [], next: null }), canEditTaxDetails: async () => false }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error("redirect " + url); },
  notFound: () => { throw new Error("404"); },
}));

import SubscriptionPage from "@/app/(app)/settings/subscription/page";
import { changeSubscription } from "@/app/(app)/settings/subscription/actions";

const studio = { id: "studio-1", name: "Example Studio", timezone: "America/Toronto" } as Studio;
const active = { plan: "studio", status: "active", overdue: false, deadline: null, change_id: "chg-1", pending: null, cancel_at: null, canceled_at: null };
let status: Record<string, unknown> = active;
let decision: Record<string, unknown> | null = null;
const requests: unknown[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-10T12:00:00Z") });
  vi.resetAllMocks();
  requests.length = 0;
  status = active;
  decision = { result: "pending", id: "chg-2" };
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  h.actor.mockResolvedValue({ studio, practitioner: { role: "owner" } });
  h.rpc.mockImplementation(async (fn: string, args: unknown) => {
    if (fn === "my_hone_billing_status") return { data: status, error: null };
    if (fn === "request_hone_subscription_change") { requests.push(args); return { data: decision, error: null }; }
    return { data: null, error: null };
  });
  h.ids.mockResolvedValue({ data: { customer: "cus_1", subscription: "sub_1", invoice: null }, error: null });
  h.process.mockResolvedValue("scheduled");
  h.consent.mockResolvedValue({ data: true, error: null });
  h.profile.mockResolvedValue({ monthly: 9900, monthlyPlan: "studio", hasMethod: true, taxIds: [], renews: 1798200000, ends: null });
});

afterEach(() => vi.useRealTimers());

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};
const toSolo = (startsOn = "December 25, 2026") => form({ target: "solo", charge_consent: "plan change 2026-12-26.solo." + startsOn });
const page = async (query = {}) => renderToStaticMarkup(await SubscriptionPage({ searchParams: Promise.resolve(query) }));

describe("cancel at the end of the period", () => {
  it("cancels only with the explicit period-end confirmation, and never immediately", async () => {
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "cancel" }))).rejects.toThrow("?error=change");
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "cancel", confirm: "cancel-now" }))).rejects.toThrow("?error=change");
    expect(requests).toEqual([]);
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "cancel", confirm: "cancel-at-period-end" })))
      .rejects.toThrow("redirect /settings/subscription?notice=cancel");
    expect(requests).toEqual([{ p_studio: studio.id, p_target: "cancel", p_version: "chg-1", p_team_version: null }]);
    expect(h.process).toHaveBeenCalledWith("chg-2");
  });

  it("undoes a scheduled cancellation, and asking twice changes nothing", async () => {
    h.process.mockResolvedValue("resumed");
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "resume" }))).rejects.toThrow("?notice=resume");
    expect(requests).toEqual([expect.objectContaining({ p_target: "resume" })]);
    decision = { result: "unchanged" };
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "resume" }))).rejects.toThrow("?notice=resume");
    decision = { result: "scheduled", cancel_at: "2026-12-25T17:00:00Z" };
    h.process.mockClear();
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "cancel", confirm: "cancel-at-period-end" }))).rejects.toThrow("?notice=cancel");
    expect(h.process).not.toHaveBeenCalled();
  });

  it("a tier change while a cancellation is scheduled asks for the undo first", async () => {
    decision = { result: "cancel_scheduled" };
    await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("?error=cancel_scheduled");
    // Stripe has no renewal date then, so the owner still hears the reason and not a general error.
    h.profile.mockResolvedValue({ hasMethod: true, taxIds: [], renews: null, ends: 1798218000 });
    status = { ...active, cancel_at: "2026-12-25T17:00:00Z" };
    await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("?error=cancel_scheduled");
    status = { ...active, overdue: true };
    await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("?error=overdue");
    expect(requests).toHaveLength(1);
  });

  it("the page offers a red period-end cancellation that names the date the team keeps access until", async () => {
    const html = await page();
    expect(html).toContain("Cancel at end of billing period");
    expect(html).toContain("Example Studio keeps full access for your whole team until December 25, 2026");
    expect(html).toContain("bg-danger-solid");
    expect(html).not.toMatch(/pause immediately|Cancel subscription now/i);
  });

  it("while scheduled: the exact end date, access kept, an undo, and no tier change", async () => {
    status = { ...active, status: "canceling", cancel_at: "2026-12-25T17:00:00Z" };
    h.profile.mockResolvedValue({ hasMethod: true, taxIds: [], renews: null, ends: 1798218000 });
    const html = await page();
    expect(html).toContain("Cancellation scheduled");
    expect(html).toContain("Your subscription ends on December 25, 2026. Your whole team keeps access until then.");
    expect(html).toContain("Undo cancellation");
    expect(html).toContain("Studio plan");
    expect(html).not.toContain("Former");
    expect(html).not.toMatch(/entries are paused|Change tier|Cancel at end of billing period/);
  });

  it("a cancellation still on its way to Stripe says so, without claiming access is paused", async () => {
    status = { ...active, status: "canceling", pending: "cancel" };
    const html = await page();
    expect(html).toContain("We’re scheduling your cancellation with Stripe. Refresh this page to check its status.");
    expect(html).not.toContain("entries are paused");
  });

  it("a failed renewal during a scheduled cancellation still shows the payment deadline and the end date", async () => {
    status = { ...active, status: "past_due", overdue: true, deadline: "2026-12-10T15:00:00Z", cancel_at: "2026-12-25T17:00:00Z" };
    const html = await page();
    expect(html).toContain("Pay before");
    expect(html).toContain("Your subscription ends on December 25, 2026.");
    expect(html).toContain("Pay outstanding invoice");
  });

  // HON-89: the same deadline and words as the owner banner and the payment-failed email
  // (tests/lib/subscriptions/billing-deadline-agreement.test.ts): studio time zone America/Toronto.
  it("the payment deadline reads exactly as the banner and the email show it", async () => {
    status = { ...active, status: "past_due", overdue: true, deadline: "2026-12-14T19:40:00Z" };
    const html = await page();
    expect(html).toContain("Pay before Dec 14, 2026, 2:40 PM EST to keep new bookings and chart entries available.");
  });
});

describe("a plan change is confirmed with the price, the date and the cancellation, and the confirmation is saved first", () => {
  it("saves the exact words for this change and this owner, then carries it out", async () => {
    h.process.mockImplementation(async () => { expect(h.consent).toHaveBeenCalledTimes(1); return "applied"; });
    await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("redirect /settings/subscription?notice=change");
    expect(h.consent).toHaveBeenCalledWith({
      p_change: "chg-2", p_user: "owner-1", p_plan: "solo", p_price_minor: 4900, p_price_currency: "usd", p_charge_version: "plan change 2026-12-26",
      p_charge_text: "By confirming, you authorize Hone Care, Inc. to charge your card $49 USD every month for the Solo plan, plus any tax that applies, " +
        "starting December 25, 2026, until you cancel. There is no charge or credit today. Your subscription renews automatically every month, " +
        "and we charge your card each time, until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until " +
        "the end of your current paid billing period.",
    });
  });

  it("a dearer plan is not requested without the ticked box, and with it the owner's own words are saved", async () => {
    status = { ...active, plan: "solo" };
    h.profile.mockResolvedValue({ monthly: 4900, monthlyPlan: "solo", renews: 1798200000 });
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "studio" }))).rejects.toThrow("redirect /settings/subscription?error=charge&plan=studio");
    expect([requests, h.consent.mock.calls]).toEqual([[], []]);
    expect(await page({ error: "charge", plan: "studio" })).toContain("Please confirm the monthly charge for your plan.");
    h.process.mockResolvedValue("applied");
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "studio", charge_consent: "plan change 2026-12-26.studio.December 25, 2026" }))).rejects.toThrow("?notice=change");
    expect(h.consent.mock.calls[0][0]).toMatchObject({
      p_change: "chg-2", p_user: "owner-1", p_plan: "studio", p_price_minor: 9900,
      p_charge_text: expect.stringContaining("I authorize Hone Care, Inc. to charge my card $99 USD every month for the Studio plan"),
    });
  });

  it("asks for a new look when the words, the plan or the date are not the ones of today, and requests nothing", async () => {
    for (const wrong of [form({ target: "solo" }), toSolo("November 25, 2026"), form({ target: "studio", charge_consent: String(toSolo().get("charge_consent")) })]) {
      await expect(changeSubscription(studio.id, "chg-1", wrong)).rejects.toThrow("?error=stale");
    }
    h.profile.mockRejectedValue(new Error("Stripe is away"));
    await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("?error=change");
    expect(requests).toEqual([]);
    expect(h.consent).not.toHaveBeenCalled();
  });

  it.each([["refused", { data: false, error: null }], ["an error", { data: null, error: { message: "x" } }]])(
    "a confirmation that could not be saved (%s) still lets the database drop the request, and the owner is told the plan was not changed", async (_label, answer) => {
      h.consent.mockResolvedValue(answer);
      for (const outcome of ["idle", "refused"]) {
        h.process.mockResolvedValue(outcome);
        await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("redirect /settings/subscription?error=unsaved&to=solo");
      }
      h.process.mockRejectedValue(new Error("the database is away"));
      await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("?error=unsaved&to=solo");
      expect(h.process).toHaveBeenCalledTimes(3);
      expect(h.process).toHaveBeenCalledWith("chg-2");
    });

  it("when only the answer to the save was lost and the change went through, it does not say the opposite", async () => {
    h.consent.mockRejectedValue(new Error("timeout"));
    h.process.mockResolvedValue("applied");
    await expect(changeSubscription(studio.id, "chg-1", toSolo())).rejects.toThrow("?notice=change");
  });

  it("the page says not changed, never processing, until the plan really is the new one", async () => {
    const told = "We couldn’t save your confirmation, so your plan was not changed. Please try again.";
    const query = { error: "unsaved", to: "solo" };
    expect(await page(query)).toContain(told);
    status = { ...active, pending: "solo" };
    const waiting = await page(query);
    expect(waiting).toContain(told);
    expect(waiting).not.toContain("Your tier change is processing");
    expect(await page()).toContain("If this message goes away and your plan is the same, the change was not made and you can try again.");
    status = { ...active, plan: "solo" };
    const done = await page(query);
    expect(done).toContain("Solo plan");
    expect(done).not.toContain("not changed");
  });

  it("cancel and undo ask for no charge confirmation and save none", async () => {
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "cancel", confirm: "cancel-at-period-end" }))).rejects.toThrow("?notice=cancel");
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "resume" }))).rejects.toThrow("?notice=resume");
    expect(h.consent).not.toHaveBeenCalled();
    expect(h.profile).not.toHaveBeenCalled();
  });
});

describe("a written-off renewal invoice", () => {
  const paused = { ...active, status: "paused", overdue: true, deadline: "2026-12-01T00:00:00.000Z" };

  it("tells the owner plainly why the studio is paused and how to recover, in two lines and without an em dash", async () => {
    status = { ...paused, written_off: true };
    const html = await page();
    expect(html).toContain("An earlier invoice was closed without payment. Pay it below, or email hello@hone.care so we can review your account.");
    expect(html).toContain("Pay outstanding invoice");
    expect(html).not.toContain("Pay your overdue invoices to resume");
    expect(html).not.toContain("—");
  });

  it("keeps today's paused wording for an ordinary overdue invoice", async () => {
    status = { ...paused, written_off: false };
    const html = await page();
    expect(html).toContain("Pay your overdue invoices to resume new bookings and chart entries.");
    expect(html).not.toContain("closed without payment");
  });
});

describe("the current Studio rate is checked again before saving a move to Solo", () => {
  const date = "December 25, 2026";
  const confirmed = (amount: number | "unknown") =>
    form({ target: "solo", charge_consent: "plan change 2026-12-26.solo." + date + ".confirm." + amount });
  it.each([
    [3900, "studio", 3900], [4899, "studio", 4899], [null, null, "unknown"], [null, "studio", "unknown"],
  ] as const)("requires confirmation when the profile has %s on %s", async (monthly, monthlyPlan, amount) => {
    h.profile.mockResolvedValue({ monthly, monthlyPlan, renews: 1798200000 });
    for (const stale of [toSolo(), confirmed(4000), confirmed(amount === "unknown" ? 3900 : "unknown")]) {
      await expect(changeSubscription(studio.id, "chg-1", stale)).rejects.toThrow("?error=stale");
    }
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "solo" }))).rejects.toThrow("?error=charge&plan=solo");
    expect([requests, h.consent.mock.calls, h.process.mock.calls]).toEqual([[], [], []]);
    await expect(changeSubscription(studio.id, "chg-1", confirmed(amount))).rejects.toThrow("?notice=change");
    expect(requests).toHaveLength(1);
    expect(h.consent).toHaveBeenCalledTimes(1);
    expect(h.consent.mock.calls[0][0]).toMatchObject({
      p_plan: "solo", p_price_minor: 4900, p_price_currency: "usd", p_charge_version: "plan change 2026-12-26",
      p_charge_text: expect.stringContaining("By confirming, you authorize Hone Care, Inc. to charge your card $49 USD"),
    });
    expect(h.process).toHaveBeenCalledTimes(1);
  });

  it("does not use a confirmation for a previous rate if the studio has since changed plans", async () => {
    await expect(changeSubscription(studio.id, "chg-1", confirmed(3900))).rejects.toThrow("?error=stale");
    expect([requests, h.consent.mock.calls, h.process.mock.calls]).toEqual([[], [], []]);
  });
});

it.each([["studio", "solo", 4900], ["solo", "studio", 9900]] as const)(
  "rejects a stale change from %s when billing already shows %s, even after confirmation",
  async (plan, monthlyPlan, monthly) => {
    status = { ...active, plan };
    h.profile.mockResolvedValue({ monthly, monthlyPlan, renews: 1798200000 });
    for (const suffix of ["", ".confirm.unknown"]) {
      const proposed = form({ target: monthlyPlan, charge_consent: "plan change 2026-12-26." + monthlyPlan + ".December 25, 2026" + suffix });
      await expect(changeSubscription(studio.id, "chg-1", proposed)).rejects.toThrow("?error=stale");
    }
    expect([requests, h.consent.mock.calls, h.process.mock.calls]).toEqual([[], [], []]);
  },
);
