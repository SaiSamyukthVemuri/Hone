import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginStudioCheckout } from "@/app/(auth)/no-access/checkout-action";
import { POLICY_ACCEPTED } from "@/lib/legal/policy-acceptance";
import { chargeConsentDetails, chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import type { PlanKey } from "@/lib/subscriptions/plans";
import { ENV_ON, fakeBilling, price, SOLO_PRICE, STUDIO_PRICE } from "./helpers/fake-billing-client";
import { namingPolicy, savedPolicy } from "./helpers/saved-policy";

// A buyer with an open payment page comes back and picks another plan or country. The earlier page is closed first, and a
// new one opens only once Stripe itself says the earlier one is expired. A model of the purchase commands and of Stripe's
// pages; tests/db/paid-signup-lifecycle.db.test.ts proves on the real commands that a late payment of an expired page opens nothing.

type Row = { id: string; plan: PlanKey; country: string; state: "open" | "expired"; session: string | null; url: string | null; leased: boolean };
type Page = { id: string; status: "open" | "complete" | "expired"; url: string; expires_at: number; metadata: Record<string, string> };
type Consent = { attempt: string; plan: string; price: number; text: string };

const S = vi.hoisted(() => ({
  rows: [] as unknown[], pages: new Map<string, unknown>(), consents: [] as unknown[], log: [] as string[],
  close: null as null | ((page: never) => void), read: null as null | ((page: never, closed: boolean) => unknown),
}));
const rows = S.rows as Row[], pages = S.pages as Map<string, Page>, consents = S.consents as Consent[];
const user = { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test", email_confirmed_at: "2026-01-01" };
const now = () => Math.floor(Date.now() / 1000);

vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("redirect " + to); } }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://sandbox.example.test" }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const query = { select: () => query, eq: () => query, limit: async () => ({ data: [], error: null }) };
    return { auth: { getUser: async () => ({ data: { user } }) }, rpc: async () => ({ data: { status: "no_invitation" }, error: null }), from: () => query };
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ ...savedPolicy(), rpc: namingPolicy(command) }) }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: () => stripe() }));

async function command(fn: string, args: Record<string, never>): Promise<{ data: unknown; error: unknown }> {
  const row = rows.find((r) => r.id === args.p_attempt);
  if (fn !== "release_hone_checkout_generation") S.log.push(fn);
  if (fn === "claim_hone_signup") {
    let own = rows.find((r) => r.state === "open");
    if (!own) rows.push((own = { id: "attempt-" + (rows.length + 1), plan: args.p_plan, country: args.p_country, state: "open", session: null, url: null, leased: false }));
    return { data: { ...own, email: user.email, created: now() }, error: null };
  }
  if (fn === "record_hone_checkout_consents") {
    consents.push({ attempt: args.p_attempt, plan: args.p_plan, price: args.p_price_minor, text: args.p_charge_text });
    return { data: true, error: null };
  }
  if (!row) throw new Error("no such purchase for " + fn);
  if (fn === "claim_hone_checkout_generation") {
    if (row.leased || row.session) return { data: null, error: null };
    row.leased = true;
    return { data: 1, error: null };
  }
  if (fn === "release_hone_checkout_generation") row.leased = false;
  if (fn === "bind_hone_checkout") {
    if (row.state !== "open" || (row.session && row.session !== args.p_session)) return { data: false, error: null };
    Object.assign(row, { session: args.p_session, url: args.p_url, leased: false });
  }
  if (fn === "expire_hone_checkout") {
    if (row.state !== "open" || (row.session && row.session !== args.p_session)) return { data: false, error: null };
    row.state = "expired";
  }
  return { data: true, error: null };
}

function stripe() {
  const fake = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }), [STUDIO_PRICE]: price({ id: STUDIO_PRICE, unit_amount: 9900 }) } });
  let closed = false;
  return Object.assign(fake, {
    createCheckoutSession: async (p: { attemptId: string; metadata: Record<string, string> }) => {
      const id = "cs_" + (pages.size + 1);
      S.log.push("open " + id);
      pages.set(id, { id, status: "open", url: "https://checkout.stripe.test/" + id, expires_at: now() + 1800, metadata: { ...p.metadata, hone_attempt_id: p.attemptId } });
      return { id, url: pages.get(id)!.url };
    },
    findAttemptSession: async (a: { id: string; session: string | null }) => {
      const page = a.session ? pages.get(a.session) : [...pages.values()].find((p) => p.metadata.hone_attempt_id === a.id);
      if (page) S.log.push("read " + page.id);
      return page && S.read ? S.read(page as never, closed) : page ? { ...page } : null;
    },
    closeCheckout: async (id: string) => {
      S.log.push("close " + id);
      closed = true;
      const page = pages.get(id)!;
      if (S.close) return S.close(page as never);
      if (page.status !== "open") throw new Error("Only Checkout Sessions with a status in [\"open\"] can be expired.");
      page.status = "expired";
    },
  });
}

async function press(plan: PlanKey, country: "CA" | "US"): Promise<string> {
  const form = new FormData();
  for (const [name, value] of [["plan", plan], ["country", country], ["charge_consent", chargeConsentValue(plan)], ["consent", POLICY_ACCEPTED]]) form.set(name, value);
  return beginStudioCheckout(form).then(() => "returned", (e: Error) => e.message.replace("redirect ", ""));
}
const opened = () => S.log.filter((l) => l.startsWith("open "));
const page = (id: string) => "https://checkout.stripe.test/" + id;

beforeEach(async () => {
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  rows.length = consents.length = 0;
  pages.clear();
  S.close = S.read = null;
  expect(await press("solo", "US")).toBe(page("cs_1"));
  S.log.length = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe("another plan or country while a payment page is open", () => {
  it.each([["studio", "US"], ["solo", "CA"], ["studio", "CA"]] as const)("closes the earlier page, hears from Stripe that it is expired, then opens %s in %s", async (plan, country) => {
    expect(await press(plan, country)).toBe(page("cs_2"));
    expect(S.log).toEqual([
      "claim_hone_signup", "read cs_1", "close cs_1", "read cs_1", "expire_hone_checkout",
      "claim_hone_signup", "record_hone_checkout_consents", "claim_hone_checkout_generation", "open cs_2", "bind_hone_checkout",
    ]);
    expect([...pages.values()].map((p) => p.status)).toEqual(["expired", "open"]);
    expect(rows.map((r) => [r.state, r.plan, r.country, r.session])).toEqual([["expired", "solo", "US", "cs_1"], ["open", plan, country, "cs_2"]]);
    expect(pages.get("cs_2")!.metadata).toMatchObject({ hone_plan: plan, hone_payment_country: country });
  });

  it("saves the consent with the purchase whose page is really paid, and leaves the earlier one as it was", async () => {
    const before = [...consents];
    await press("studio", "CA");
    pages.get("cs_2")!.status = "complete";
    const paid = rows.find((r) => r.session === "cs_2")!;
    expect(consents.filter((c) => c.attempt === paid.id)).toEqual([{ attempt: paid.id, plan: "studio", price: 9900, text: expect.stringContaining(chargeConsentDetails("studio")) }]);
    expect(consents.filter((c) => c.attempt !== paid.id)).toEqual(before);
    expect(before).toEqual([{ attempt: "attempt-1", plan: "solo", price: 4900, text: expect.stringContaining(chargeConsentDetails("solo")) }]);
  });

  it("the same plan and country goes back to the same page", async () => {
    expect(await press("solo", "US")).toBe(page("cs_1"));
    expect(S.log.filter((l) => /^(open|close)/.test(l))).toEqual([]);
  });

  it("paid in the other tab at the same moment: no second page, the buyer goes to the finishing page", async () => {
    S.close = (p: Page) => { p.status = "complete"; throw new Error("not open"); };
    expect(await press("studio", "US")).toContain("reason=confirming-payment");
    expect(opened()).toEqual([]);
    expect(S.log).not.toContain("expire_hone_checkout");
    expect(rows.map((r) => r.state)).toEqual(["open"]);
    expect(consents).toHaveLength(1);
  });

  it("already paid before the press: nothing is closed", async () => {
    pages.get("cs_1")!.status = "complete";
    expect(await press("studio", "US")).toContain("reason=confirming-payment");
    expect(S.log).toEqual(["claim_hone_signup", "read cs_1"]);
  });

  it.each([
    ["Stripe refuses while a payment is under way", () => { throw new Error("a payment is being processed"); }, null],
    ["the closing times out and the page is still open", () => { throw new Error("timeout"); }, null],
    ["Stripe says yes, but still reports the page open", () => undefined, null],
    ["the closing worked and the next read fails", (p: Page) => { p.status = "expired"; }, () => { throw new Error("away"); }],
    ["the next read finds nothing", (p: Page) => { p.status = "expired"; }, () => null],
    ["the next read has no status", (p: Page) => { p.status = "expired"; }, (p: Page) => ({ ...p, status: null })],
    ["the next read is another page", (p: Page) => { p.status = "expired"; }, (p: Page) => ({ ...p, id: "cs_x" })],
  ])("opens nothing and says so when %s", async (_label, close, after) => {
    S.close = close as never;
    if (after) S.read = ((p: Page, closed: boolean) => (closed ? after(p) : { ...p })) as never;
    expect(await press("studio", "CA")).toBe("/no-access?reason=checkout-close&plan=studio&country=CA");
    expect(opened()).toEqual([]);
    expect(rows.map((r) => r.state)).toEqual(["open"]);
    expect(consents).toHaveLength(1);
  });

  it("goes on when the closing times out but Stripe reports the page expired", async () => {
    S.close = (p: Page) => { p.status = "expired"; throw new Error("timeout"); };
    expect(await press("studio", "US")).toBe(page("cs_2"));
  });

  it("does not ask Stripe to close anything when the first read fails", async () => {
    S.read = () => { throw new Error("away"); };
    expect(await press("studio", "US")).toContain("reason=checkout-unavailable");
    expect(S.log).toEqual(["claim_hone_signup", "read cs_1"]);
  });

  it("two presses at once open one new page", async () => {
    const answers = await Promise.all([press("studio", "US"), press("studio", "US")]);
    expect(opened()).toEqual(["open cs_2"]);
    expect(rows.filter((r) => r.state === "open")).toHaveLength(1);
    expect([...pages.values()].filter((p) => p.status === "open")).toHaveLength(1);
    for (const to of answers) expect(to === page("cs_2") || /reason=(confirming-payment|checkout-expired)/.test(to)).toBe(true);
    expect(answers).toContain(page("cs_2"));
  });

  it("two tabs with different choices never leave two open pages, and neither closes twice", async () => {
    await Promise.all([press("studio", "US"), press("solo", "CA")]);
    expect([...pages.values()].filter((p) => p.status === "open").length).toBeLessThanOrEqual(1);
    expect(rows.filter((r) => r.state === "open")).toHaveLength(1);
    expect(S.log.filter((l) => l === "close cs_2")).toEqual([]);
  });

  it("a page Hone never bound is left alone", async () => {
    rows[0].session = rows[0].url = null;
    expect(await press("studio", "US")).toContain("reason=checkout-open");
    expect(S.log.filter((l) => l.startsWith("close"))).toEqual([]);
  });
});
