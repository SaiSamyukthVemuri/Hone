import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildStatement } from "@/lib/commercial/statement";
import { EMPTY_FORM, type StudioForm } from "@/lib/commercial/offer";

const S = "11111111-1111-4111-8111-111111111111", OFFER = "44444444-4444-4444-8444-444444444444";
const h = vi.hoisted(() => ({
  user: { id: "user-1", email: "owner@example.test" } as { id: string; email: string } | null, role: "owner", studio: "11111111-1111-4111-8111-111111111111",
  answers: {} as Record<string, unknown>, rows: {} as Record<string, unknown>, calls: [] as [string, Record<string, unknown>][],
  alert: vi.fn(async (_alert: { event: string; studioId?: string | null; safeDetails?: Record<string, unknown> }) => true), retrieve: vi.fn(), update: vi.fn(), coupon: vi.fn(), sessions: [] as object[], expire: vi.fn(), log: vi.fn(async () => true),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlertDurably: h.alert }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("REDIRECT:" + to); }, notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: h.role }, studio: { id: h.studio } }) }));
vi.mock("@/lib/admin", async (real) => ({ ...(await real<object>()), isAdmin: (u: { email: string } | null) => u?.email === "operator@example.test" }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: h.log }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://twin.example.test" }));
const rpc = async (fn: string, args: Record<string, unknown>) => { h.calls.push([fn, args]); const a = h.answers[fn]; return a instanceof Error ? { data: null, error: { message: "refused" } } : { data: a ?? null, error: null }; };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user }, error: null }) }, rpc }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc, auth: { admin: { getUserById: async () => ({ data: { user: { email: "owner@example.test", email_confirmed_at: "2026-01-01" } }, error: null }) } },
  from: (table: string) => { const b: Record<string, unknown> = {}; for (const k of ["select", "eq", "is", "in", "not", "order", "limit"]) b[k] = () => b; b.maybeSingle = async () => ({ data: h.rows[table] ?? null, error: null }); b.then = (ok: (v: unknown) => unknown) => ok({ data: h.rows[table] ?? [], error: null }); return b; },
}) }));
vi.mock("stripe", async (real) => { const S = (await real<{ default: object }>()).default; return { default: Object.assign(function () { return { on: () => undefined, subscriptions: { retrieve: h.retrieve, update: h.update }, coupons: { retrieve: h.coupon }, checkout: { sessions: { expire: h.expire, async *list() { yield* h.sessions; } } } }; }, S) }; });

import { acceptNewOfferAction } from "@/app/(app)/settings/subscription/offer-actions";
import { offerToCurrentOwnerAction, withdrawCurrentOfferAction } from "@/app/admin/studios/[id]/agreement-actions";
import { checkBookingLinkAction } from "@/app/admin/studios/new/booking-link-action";
import { applyOfferPrice } from "@/lib/commercial/offer-price";
import { cannotPay, CHECKOUT_KNOWS_OFFERS, paidOffersOpen, type Admin } from "@/lib/commercial/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

const statement = buildStatement({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "one_dollar", freeThrough: null, months: 3 }, true, "current");
const waiting = { offer: { agreement_id: OFFER, statement, plan: "studio", paid: true }, agreed: null, running: false };
const yes = () => { const f = new FormData(); f.set("consent", POLICY_PUBLISHED_ON); return f; };
const price = (over: object = {}, asked = new Date()) => ({ agreement_id: OFFER, asked_at: asked.toISOString(), subscription_id: "sub_1", hone_studio_agreements: { plan: "studio", arrangement: "one_dollar", offer_months: 3, state: "accepted", ...over } });

beforeEach(() => {
  vi.unstubAllEnvs(); vi.clearAllMocks(); vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(h, { user: { id: "user-1", email: "owner@example.test" }, role: "owner", studio: S, calls: [], rows: {}, sessions: [], answers: { my_new_offer: waiting, note_offer_price: true } });
});
const ran = () => h.calls.map(([fn]) => fn).filter((fn) => fn !== "my_new_offer");

describe("the owner accepts a new offer", () => {
  it("passes the session's own user and studio, then goes to the payment of that plan", async () => {
    h.answers.accept_current_offer = { status: "accepted", plan: "studio", arrangement: "one_dollar", months: 3, subscription: null };
    await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("REDIRECT:/settings/subscription?plan=studio");
    expect(h.calls.at(-1)).toEqual(["accept_current_offer", { p_user: "user-1", p_studio: S, p_agreement: OFFER }]);
  });
  it("runs no command without the tick, for another studio, for a member who is not the owner, or for an older version", async () => {
    expect((await acceptNewOfferAction(S, OFFER, null, new FormData()))?.error).toContain("confirm");
    h.studio = OFFER;
    expect((await acceptNewOfferAction(S, OFFER, null, yes()))?.error).toContain("Only an owner");
    h.studio = S; h.role = "practitioner";
    expect((await acceptNewOfferAction(S, OFFER, null, yes()))?.error).toContain("Only an owner");
    h.role = "owner";
    expect((await acceptNewOfferAction(S, S, null, yes()))?.error).toContain("changed or withdrew");
    expect(ran()).toEqual([]);
  });
  describe("while a payment page of this studio is open in another tab", () => {
    const metadata = { hone_studio_id: S, hone_attempt_id: "attempt-1", hone_user_id: "user-2" };
    const session = (over: object = {}) => ({ id: "cs_1", status: "open", livemode: false, metadata, ...over });
    beforeEach(() => {
      vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
      h.expire.mockReset().mockResolvedValue({});
      h.answers.accept_current_offer = { status: "accepted", plan: "studio", arrangement: "one_dollar", subscription: null };
    });
    it("closes it at Stripe and in Hone first, looks again after, and leaves every other page alone", async () => {
      h.sessions = [session({ id: "cs_other", metadata: { ...metadata, hone_studio_id: OFFER } }), session({ id: "cs_old", status: "expired" }), session(), session({ id: "cs_restart", metadata: { ...metadata, hone_restart_id: "restart-1" } })];
      h.expire.mockImplementation(async (id: string) => { h.calls.push(["stripe", { id }]); h.sessions = h.sessions.filter((s) => (s as { id: string }).id !== id); });
      await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("?plan=studio");
      expect(ran()).toEqual(["stripe", "stripe", "expire_hone_checkout", "accept_current_offer"]);
      expect(h.expire.mock.calls.flat()).toEqual(["cs_1", "cs_restart"]);
      expect(h.calls.find(([fn]) => fn === "expire_hone_checkout")![1]).toEqual({ p_attempt: "attempt-1", p_user: "user-2", p_session: "cs_1", p_generation: null });
    });
    it("a page that opened just while the offer was accepted is closed too", async () => {
      h.answers.accept_current_offer = null;
      Object.defineProperty(h.answers, "accept_current_offer", { get: () => { h.sessions = [session()]; return { status: "accepted", plan: "studio", subscription: null }; } });
      await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("?plan=studio");
      expect(h.expire).toHaveBeenCalledExactlyOnceWith("cs_1");
    });
    it("accepts nothing when it cannot be closed or was just paid", async () => {
      h.sessions = [session()];
      h.expire.mockRejectedValue(new Error("already complete"));
      expect((await acceptNewOfferAction(S, OFFER, null, yes()))?.error).toContain("could not close a payment page");
      h.sessions = [session({ status: "complete", subscription: "sub_9" })];
      h.retrieve.mockResolvedValue({ status: "active" });
      expect((await acceptNewOfferAction(S, OFFER, null, yes()))?.error).toContain("being confirmed");
      expect(ran()).toEqual([]);
      h.retrieve.mockResolvedValue({ status: "canceled" });
      await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("?plan=studio");
    });
  });
  describe("with a live key, where Hone never changes a running subscription", () => {
    const alerts = () => h.alert.mock.calls.map(([alert]) => [alert.event, alert.studioId, alert.safeDetails?.studio_id]);
    beforeEach(() => vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "rk_live_fixture"));
    it("a studio that pays already accepts nothing, reads why, and the operator is told", async () => {
      h.answers.my_new_offer = { ...waiting, running: true };
      const error = (await acceptNewOfferAction(S, OFFER, null, yes()))?.error;
      expect(error).toContain("You did not accept this offer, and your price stays the same");
      expect(error).not.toMatch(/Stripe|live/);
      expect(ran()).toEqual([]);
      expect(alerts()).toEqual([["studio_offer_price_refused", undefined, S]]);
    });
    it("when the payment arrives in the same moment, the operator is told that the price is not set", async () => {
      vi.stubEnv("HONE_BILLING_ACCOUNT_ID", "acct_fixture");
      h.answers.accept_current_offer = { status: "accepted", plan: "studio", subscription: "sub_1" };
      await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("notice=offer-waiting");
      expect(alerts()).toEqual([["studio_offer_price_not_set", undefined, S]]);
    });
  });
  it("when the second look fails, the offer stands and the operator is told", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
    h.expire.mockReset().mockRejectedValue(new Error("socket"));
    Object.defineProperty(h.answers, "accept_current_offer", { get: () => { h.sessions = [{ id: "cs_late", status: "open", livemode: false, metadata: { hone_studio_id: S } }]; return { status: "accepted", plan: "studio", subscription: null }; } });
    await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("?plan=studio");
    expect(h.alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "studio_offer_price_page_open", severity: "critical", safeDetails: { studio_id: S, agreement: OFFER } }));
  });
  it("a paying studio gets the price at Stripe, and a silent Stripe is said and kept for a retry", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
    h.answers.accept_current_offer = { status: "accepted", plan: "studio", subscription: "sub_1" };
    h.rows.hone_offer_prices = price();
    h.retrieve.mockResolvedValue({ discounts: [] });
    h.update.mockResolvedValue({ discounts: [{ id: "di_1", source: { coupon: "hone_1usd_studio_3m" } }] });
    await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("REDIRECT:/settings/subscription?notice=offer");
    expect(h.update).toHaveBeenCalledExactlyOnceWith("sub_1", { discounts: [{ coupon: "hone_1usd_studio_3m" }], expand: ["discounts"] }, { idempotencyKey: "hone-offer-price-" + OFFER });
    h.update.mockRejectedValue(new Error("socket"));
    h.calls = [];
    await expect(acceptNewOfferAction(S, OFFER, null, yes())).rejects.toThrow("notice=offer-waiting");
    expect(ran()).toEqual(["accept_current_offer"]);
  });
});

describe("the price at Stripe", () => {
  const apply = () => applyOfferPrice(createAdminClient() as Admin, S);
  it("never touches a live subscription", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_live_fixture");
    h.rows.hone_offer_prices = price();
    expect(await apply()).toBe("not_here");
    expect(h.retrieve).not.toHaveBeenCalled();
  });
  it("is not set twice, so its months never start again, and the standard price removes it", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
    h.rows.hone_offer_prices = price();
    h.retrieve.mockResolvedValue({ discounts: [{ id: "di_1", source: { coupon: "hone_1usd_studio_3m" } }] });
    expect(await apply()).toBe("applied");
    expect(h.update).not.toHaveBeenCalled();
    h.rows.hone_offer_prices = price({ arrangement: "standard", offer_months: null });
    h.update.mockResolvedValue({ discounts: [] });
    expect(await apply()).toBe("applied");
    expect(h.update.mock.calls[0]![1]).toEqual({ discounts: "", expand: ["discounts"] });
  });
  it("is taken off again when the plan changed or ended while Stripe was asked", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
    h.rows.hone_offer_prices = price();
    h.answers.note_offer_price = false;
    const on = { discounts: [{ id: "di_1", source: { coupon: "hone_1usd_studio_3m" } }] };
    h.retrieve.mockResolvedValue(on);
    h.update.mockResolvedValue({ discounts: [] });
    expect(await apply()).toBe("none");
    expect(h.update).toHaveBeenCalledExactlyOnceWith("sub_1", { discounts: "", expand: ["discounts"] }, { idempotencyKey: "hone-offer-price-undo-" + OFFER });
    h.update.mockRejectedValue(new Error("socket"));
    expect(await apply()).toBe("unsure");
  });
  it("more than a day later a price for some months is left to a person, because its months may be over", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
    const old = new Date(Date.now() - 24 * 3_600_000);
    h.rows.hone_offer_prices = price({}, old);
    expect(await apply()).toBe("late");
    expect(h.retrieve).not.toHaveBeenCalled();
    h.retrieve.mockResolvedValue({ discounts: [{ id: "di_1", source: { coupon: "hone_1usd_studio_ongoing" } }] });
    h.rows.hone_offer_prices = price({ offer_months: null }, old);
    expect(await apply()).toBe("applied");
  });
});

describe("Hone makes the offer", () => {
  const form: StudioForm = { ...EMPTY_FORM, plan: "studio", arrangement: "complimentary" };
  beforeEach(() => {
    h.user = { id: "operator-1", email: "operator@example.test" };
    h.rows = { studios: { name: "Example", timezone: "America/Toronto", owner_email: "owner@example.test" }, practitioners: [{ user_id: "user-1", email: "owner@example.test" }] };
    h.answers.offer_to_current_owner = { status: "offered", agreement_id: OFFER };
    h.answers.hone_studio_subscriptions = [];
  });
  it("refuses everybody but a platform administrator before any command", async () => {
    h.user = { id: "user-1", email: "owner@example.test" };
    for (const run of [() => offerToCurrentOwnerAction({ studioId: S, form, reason: "x" }), () => withdrawCurrentOfferAction(S, OFFER), () => checkBookingLinkAction("example")]) await expect(run()).rejects.toThrow("Not authorized.");
    expect(h.calls).toEqual([]);
  });
  it("needs a reason, writes the words for this reader, and names nobody as payer who cannot pay", async () => {
    expect(await offerToCurrentOwnerAction({ studioId: S, form, reason: " " })).toEqual({ status: "reason" });
    expect(await offerToCurrentOwnerAction({ studioId: S, form, reason: "Agreed" })).toEqual({ status: "offered" });
    expect(h.calls.at(-1)![1]).toMatchObject({ p_studio: S, p_reason: "Agreed", p_actor: "operator-1", p_terms: { arrangement: "complimentary", offer_months: null } });
    expect(await offerToCurrentOwnerAction({ studioId: S, form: { ...form, arrangement: "standard" }, reason: "Agreed" })).toMatchObject({ status: "invalid", errors: { arrangement: expect.stringContaining("cannot pay by card yet") } });
  });
  it("says that a used booking link is taken, and names the next free one", async () => {
    h.rows.studios = [{ slug: "example" }, { slug: "example-2" }];
    expect(await checkBookingLinkAction("example")).toEqual({ status: "taken", instead: "example-3" });
    expect(await checkBookingLinkAction("fresh")).toEqual({ status: "free" });
    expect(await checkBookingLinkAction("admin")).toEqual({ status: "unusable" });
  });
});

describe("the $1 price and the checkout", () => {
  it("can be offered exactly when the checkout applies it, or the owner would be charged the full price", async () => {
    expect(CHECKOUT_KNOWS_OFFERS).toBe(readFileSync("lib/subscriptions/checkout-session.ts", "utf8").includes("hone_accepted_offer"));
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
    vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
    expect(await cannotPay({ arrangement: "standard" }, "owner@example.test")).toBe(false);
    expect(await cannotPay({ arrangement: "one_dollar" }, "owner@example.test")).toBe(!CHECKOUT_KNOWS_OFFERS);
    vi.unstubAllEnvs();
    expect(await cannotPay({ arrangement: "standard" }, "owner@example.test")).toBe(true);
    expect(await cannotPay({ arrangement: "complimentary" }, "owner@example.test")).toBe(false);
  });
  it("with a live key stays closed until Hone's key finds all six right coupons, and the standard price stays open", async () => {
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
    vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "rk_live_fixture");
    vi.stubEnv("HONE_TURNSTILE_SITE_KEY", "0x4AAAAAAAfixturefixture01");
    expect(await paidOffersOpen()).toEqual({ standard: true, dollar: false });
    vi.stubEnv("HONE_BILLING_ACCOUNT_ID", "acct_fixture");
    const coupon = async (id: string) => ({ id, valid: true, livemode: true, currency: "usd", amount_off: id.includes("solo") ? 4800 : 9800, ...(id.endsWith("ongoing") ? { duration: "forever" } : { duration: "repeating", duration_in_months: Number(id.at(-2)) }) });
    h.coupon.mockImplementation(coupon);
    expect(await paidOffersOpen()).toEqual({ standard: true, dollar: true });
    expect(h.coupon).toHaveBeenCalledTimes(6);
    for (const wrong of [async () => { throw new Error("resource_missing"); }, async () => ({ ...(await coupon("hone_1usd_solo_3m")), livemode: false })]) {
      h.coupon.mockImplementation((id: string) => (id === "hone_1usd_solo_3m" ? wrong() : coupon(id)));
      expect(await paidOffersOpen()).toEqual({ standard: true, dollar: false });
      expect(await cannotPay({ arrangement: "one_dollar" }, "owner@example.test")).toBe(true);
      expect(await cannotPay({ arrangement: "standard" }, "owner@example.test")).toBe(false);
    }
  });
});
