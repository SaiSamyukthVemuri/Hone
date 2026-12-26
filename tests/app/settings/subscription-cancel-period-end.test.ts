import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Studio } from "@/lib/types/database";

// Sam (6 Dec, #1878): Settings > Subscription. Cancel is a red destructive action that takes effect at the END of the paid
// period; the team keeps access until then; the exact end date is shown; the owner can undo it before that date. Migration 0430.

const h = vi.hoisted(() => ({ rpc: vi.fn(), ids: vi.fn(), actor: vi.fn(), process: vi.fn(), profile: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: h.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "owner-1" } } }) },
  rpc: (fn: string, args: unknown) => h.rpc(fn, args),
}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: (fn: string, args: unknown) => h.ids(fn, args) }) }));
vi.mock("@/lib/subscriptions/subscription-change", () => ({ processSubscriptionChange: h.process }));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({ billingProfile: h.profile, billingInvoices: async () => ({ rows: [], next: null }), canEditTaxId: async () => false }),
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
  h.profile.mockResolvedValue({ hasMethod: true, taxIds: [], renews: 1798200000, ends: null });
});

afterEach(() => vi.useRealTimers());

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};
const page = async () => renderToStaticMarkup(await SubscriptionPage({ searchParams: Promise.resolve({}) }));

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
    await expect(changeSubscription(studio.id, "chg-1", form({ target: "solo" }))).rejects.toThrow("?error=cancel_scheduled");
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
