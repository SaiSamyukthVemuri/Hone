// @vitest-environment jsdom
import { replayPair } from "../../helpers/replay";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner-only Admin page "Taxes". The real page, actions, audit writer and billing client run; only Stripe's transport, the
// session and the database are stand-ins. Synthetic names and ids only.
const NOW = new Date("2026-12-24T12:00:00Z");
const at = (iso: string) => Date.parse(iso) / 1000;
type Any = Record<string, unknown>;
const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string }, registrations: [] as Record<string, unknown>[], subs: [] as Record<string, unknown>[], settings: {} as Record<string, unknown>,
  audit: [] as Record<string, unknown>[], rpc: [] as [string, Record<string, unknown>][], order: [] as string[],
  auditFails: false, down: [] as string[], answer: null as null | (() => never), previewTax: 0, preview: null as null | [number, string][], pushed: [] as string[], noStudio: false,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ push: (path: string) => S.pushed.push(path) }), usePathname: () => "/admin/taxes" }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string } | null) => u?.email === "op@example.invalid" }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user }, error: null }) } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      S.rpc.push([fn, args]);
      if (fn === "owe_hone_tax_start") return S.down.includes("notices") ? { data: null, error: { code: "57014" } } : { data: true, error: null };
      return { data: S.noStudio ? [] : (args.p_attempts as string[]).map((attempt_id, i) => ({ attempt_id, studio_id: "00000000-0000-4000-8000-00000000000" + i, studio_name: "Studio " + "ABCDEFGH"[i] })), error: null };
    },
    from: (table: string) => {
      if (table !== "admin_action_events") throw new Error(table);
      const hidden = new Set<unknown>();
      let only: unknown[] | null = null;
      const rows = { select: () => rows, eq: () => rows, in: (_column: string, values: unknown[]) => { only = values; return rows; }, neq: (_column: string, value: string) => { hidden.add(value); return rows; }, order: () => rows, limit: async (n: number) => S.down.includes("history") ? { data: null, error: { code: "x" } } : { data: [...S.audit].reverse().filter((row) => !hidden.has(row.outcome) && (!only || only.includes(row.action))).slice(0, Math.min(n, 1000)), error: null } };
      return { ...rows, insert: async (row: Record<string, unknown>) => {
        S.order.push("audit:" + row.outcome);
        if (S.auditFails) return { error: { code: "57014" } };
        S.audit.push({ created_at: new Date().toISOString(), ...row });
        return { error: null };
      } };
    },
  }),
}));

const stripe = new Stripe("sk_test_unit");
const proto = (resource: object) => Object.getPrototypeOf(resource);
const pages = (what: string, rows: () => Any[]) => () => ({ async *[Symbol.asyncIterator]() { if (S.down.includes(what)) throw new Error("away"); yield* rows(); } });
const create = vi.fn();
const update = vi.fn();
const registration = (place: string, status: string, from: number, until: number | null = null, id = "taxreg_" + place.replace("-", "") + status): Any => {
  const [country, region] = place.split("-");
  const country_options = country === "US" ? { us: { state: region, type: "state_sales_tax" } }
    : { ca: region ? { type: "province_standard", province_standard: { province: region } } : { type: "standard" } };
  return { id, country, country_options, status, active_from: from, expires_at: until, livemode: false };
};
const taxLine = (amount: number, tax: string) => {
  const [, country, state = null, tax_type] = /^(..)(?:-(.+))?\/(.+)$/.exec(tax)!;
  return { amount, tax_rate_details: { tax_rate: { country, state, tax_type } } };
};
let seq = 0;
const subscriber = (country: string, state: string, over: { renews?: number; tax?: number; taxOn?: boolean; invoice?: Any; sub?: Any } = {}): Any => {
  const n = String(++seq).padStart(12, "0");
  const renews = over.renews ?? at("2027-01-20T00:00:00Z");
  const before = new Date(renews * 1000);
  before.setUTCMonth(before.getUTCMonth() - 1);
  return {
    id: "sub_" + n, status: "active", livemode: false, cancel_at_period_end: false, cancel_at: null, cancellation_details: null, start_date: at("2026-06-01T00:00:00Z"), billing_cycle_anchor: renews,
    automatic_tax: { enabled: over.taxOn ?? true, disabled_reason: null }, customer: { id: "cus_" + n, address: { country, state } },
    metadata: { hone_attempt_id: "22222222-2222-4222-8222-" + n, hone_user_id: "11111111-1111-4111-8111-111111111111", hone_plan: "solo" },
    latest_invoice: { id: "in_" + n, status: "paid", automatic_tax: { enabled: true }, created: before.getTime() / 1000, total_taxes: [taxLine(over.tax ?? 0, `${country}-${state}/sales_tax`)], last_finalization_error: null, ...over.invoice },
    items: { data: [{ price: { id: "price_testSolo123", currency: "usd", unit_amount: 4900, livemode: false, recurring: { interval: "month", interval_count: 1 } }, quantity: 1, current_period_start: before.getTime() / 1000, current_period_end: renews }] },
    ...over.sub,
  };
};

const ADMIN = { id: "33333333-3333-4333-8333-333333333333", email: "op@example.invalid" };
const REQUEST = "44444444-4444-4444-8444-444444444444";
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  seq = 0;
  Object.assign(S, {
    user: ADMIN, registrations: [], subs: [], audit: [], rpc: [], order: [], auditFails: false, down: [], previewTax: 0, preview: null, pushed: [], noStudio: false,
    settings: { status: "active", status_details: { active: {} }, livemode: false, defaults: { tax_code: "txcd_10103001", tax_behavior: "inferred_by_currency", provider: "stripe" }, head_office: { address: { country: "US", state: "CO" } } },
  });
  create.mockImplementation(async (params: Any) => { S.order.push("stripe"); const r = { id: "taxreg_new", livemode: false, status: "active", expires_at: null, ...params, active_from: 1 }; S.registrations.push(r); return r; });
  update.mockImplementation(async (id: string, params: Any) => { S.order.push("stripe"); return { ...S.registrations.find((r) => r.id === id), ...params }; });
  vi.spyOn(proto(stripe.tax.registrations), "list").mockImplementation(pages("registrations", () => S.registrations) as never);
  vi.spyOn(proto(stripe.tax.registrations), "create").mockImplementation(create);
  vi.spyOn(proto(stripe.tax.registrations), "update").mockImplementation(update);
  vi.spyOn(proto(stripe.tax.settings), "retrieve").mockImplementation((async () => { if (S.down.includes("settings")) throw new Error("away"); return S.settings; }) as never);
  vi.spyOn(proto(stripe.subscriptions), "list").mockImplementation(pages("subscriptions", () => S.subs) as never);
  vi.spyOn(proto(stripe.invoices), "createPreview").mockImplementation((async ({ subscription }: { subscription: string }) => { if (S.down.includes(subscription)) throw new Error("away"); return { livemode: false, currency: "usd", subtotal: 4900, total: 4900 + S.previewTax, total_taxes: (S.preview ?? [[S.previewTax, "US-TX/sales_tax"]]).map(([amount, tax]) => taxLine(amount, tax)) }; }) as never);
  vi.spyOn(proto(stripe.invoices), "retrieve").mockImplementation((async (id: string) => {
    const inv = S.subs.map((s) => s.latest_invoice as Any).find((i) => i.id === id)!;
    return { livemode: false, lines: { data: [] }, total_discount_amounts: [], currency: "usd", starting_balance: 0, ending_balance: 0, automatic_tax: { enabled: true, status: "complete" }, ...inv };
  }) as never);
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_unit");
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const mock of [create, update]) mock.mockReset();
  document.body.replaceChildren();
});

const { startTaxAction, endTaxAction, emailOwnersAction } = await import("@/app/admin/taxes/actions");
const start = (over: Any = {}) => startTaxAction({ request: REQUEST, place: "US-TX", kind: "", day: "now", reason: "Registered in Texas", name: "Texas", ...over } as Parameters<typeof startTaxAction>[0]);
const end = (over: Any = {}) => endTaxAction({ request: REQUEST, registration: "taxreg_USTXactive", state: "active", day: "now", reason: "Stopped selling there", name: "Texas", ...over } as Parameters<typeof endTaxAction>[0]);
const lines = (action: string) => S.audit.filter((row) => row.action === action).map((row) => row.outcome);
const owed = () => S.rpc.filter(([fn]) => fn === "owe_hone_tax_start").map(([, args]) => String(args.p_subscription).slice(-1)).join("");
const refusal = (message: string) => () => { throw new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", message }); };

describe("starting to collect", () => {
  it("writes the line first, then asks Stripe once for that place from midnight there, then writes the outcome", async () => {
    expect(await start({ day: "2027-01-03" })).toEqual({ status: "done" });
    expect(S.order.slice(0, 3)).toEqual(["audit:started", "stripe", "audit:succeeded"]);
    expect(create.mock.calls).toEqual([[
      { country: "US", country_options: { us: { state: "TX", type: "state_sales_tax" } }, active_from: at("2027-01-03T06:00:00Z") },
      { idempotencyKey: `hone-${REQUEST}-US-TX-from-January-3-2027` },
    ]]);
    expect(S.audit[1]).toMatchObject({
      actor_user_id: ADMIN.id, actor_email: ADMIN.email, target_type: "tax_place", target_id: "US-TX", action: "tax_collection_started", outcome: "succeeded", request_id: REQUEST,
      metadata: { place: "Texas", tax: "Sales tax", mode: "test", before: "none", after: "from January 3, 2027", reason: "Registered in Texas", registration: "taxreg_new" },
    });
  });

  it.each([
    ["CA", "standard", "Canada", { type: "standard" }],
    ["CA", "simplified", "Canada", { type: "simplified" }],
    ["CA-QC", "", "Quebec", { type: "province_standard", province_standard: { province: "QC" } }],
  ])("Canada: %s %s is its own entry in Stripe", async (place, kind, name, ca) => {
    expect(await start({ place, kind, name })).toEqual({ status: "done" });
    expect(create.mock.calls[0][0]).toEqual({ country: "CA", country_options: { ca }, active_from: "now" });
  });

  it("asks which GST registration Hone has instead of choosing one, and takes no kind for a province", async () => {
    expect(await start({ place: "CA", name: "Canada" })).toMatchObject({ status: "invalid", field: "kind" });
    expect(await start({ place: "CA-BC", kind: "simplified", name: "British Columbia" })).toEqual({ status: "done" });
    expect(create.mock.calls[0][0].country_options.ca.type).toBe("province_standard");
  });

  it.each([
    ["a place Stripe does not take", { place: "US-OR" }, "place"], ["today or earlier", { day: "2026-12-24" }, "day"], ["no day", { day: "" }, "day"], ["a day that does not exist", { day: "2027-02-31x" }, "day"],
    ["no reason", { reason: " " }, "reason"], ["another name", { name: "texas" }, "name"],
  ])("is not sent with %s", async (_what, over, field) => {
    expect(await start(over)).toMatchObject({ status: "invalid", field });
    expect([create.mock.calls, S.audit]).toEqual([[], []]);
  });

  it("is refused for anyone who is not a platform admin, and that attempt is written down", async () => {
    S.user = { id: ADMIN.id, email: "owner@example.invalid" };
    expect(await start()).toEqual({ status: "refused", said: "Not authorized." });
    expect(await end()).toEqual({ status: "refused", said: "Not authorized." });
    expect(S.audit.map((row) => [row.outcome, row.action, row.actor_email])).toEqual([["blocked", "tax_collection_started", null], ["blocked", "tax_collection_ended", null]]);
    S.user = null;
    expect(await start()).toEqual({ status: "refused", said: "Not authorized." });
    expect([create, update].flatMap((mock) => mock.mock.calls)).toEqual([]);
  });

  it("does not ask Stripe when the line cannot be saved", async () => {
    S.auditFails = true;
    expect(await start()).toEqual({ status: "unsaved" });
    expect(create).not.toHaveBeenCalled();
  });

  it("never makes a second entry for a place that has one, now or later, but can follow one that ends", async () => {
    S.registrations = [registration("US-TX", "scheduled", at("2027-02-01T06:00:00Z"))];
    expect(await start()).toEqual({ status: "exists" });
    S.registrations = [registration("US-TX", "active", 1, at("2027-01-10T06:00:00Z"))];
    expect(await start()).toEqual({ status: "exists" });
    expect(await start({ day: "2027-01-10" })).toEqual({ status: "done" });
    S.registrations = [registration("US-TX", "expired", 1, 2), registration("US-TX", "scheduled", at("2027-02-01T06:00:00Z"), at("2027-02-01T06:00:01Z"), "taxreg_canceled")];
    expect(await start()).toEqual({ status: "done" });
    S.registrations = [registration("CA", "active", 1)];
    expect(await start({ place: "CA", kind: "simplified", name: "Canada" })).toEqual({ status: "exists" });
  });

  it("says what Stripe said when it refuses, and does not guess when no answer came", async () => {
    create.mockImplementationOnce(refusal("There's a conflicting registration."));
    expect(await start()).toEqual({ status: "refused", said: "There's a conflicting registration." });
    expect(S.audit.map((row) => row.outcome)).toEqual(["started", "failed"]);
    create.mockImplementationOnce(() => { throw new Stripe.errors.StripeConnectionError({ type: "api_error", message: "timeout" }); });
    expect(await start()).toEqual({ status: "unknown" });
    expect(lines("tax_collection_started")).toEqual(["started", "failed", "started"]);
    expect(await start()).toEqual({ status: "done" });
    expect(new Set(create.mock.calls.map(([, options]) => options.idempotencyKey)).size).toBe(1);
    S.down = ["registrations"];
    expect(await start({ request: REQUEST.replace("4", "5") })).toEqual({ status: "unread" });
  });

  it("keeps a registration number out of the history", async () => {
    await start({ reason: "CRA number 123456789 RT0001" });
    expect(JSON.stringify(S.audit)).not.toContain("123456789");
  });

  it("emails now the owners there who renew within 8 days and paid no tax before; Stripe's own notice covers the others", async () => {
    const soon = at("2026-12-28T00:00:00Z");
    S.previewTax = 323;
    S.subs = [
      subscriber("US", "TX", { renews: soon }), subscriber("US", "TX"), subscriber("US", "NY", { renews: soon }), subscriber("US", "TX", { renews: soon, tax: 300 }),
      subscriber("US", "TX", { renews: soon, sub: { cancel_at_period_end: true } }), subscriber("US", "TX", { renews: soon, taxOn: false }),
    ];
    expect(await start()).toEqual({ status: "done" });
    expect(S.rpc.filter(([fn]) => fn.startsWith("owe_"))).toEqual([["owe_hone_tax_start", {
      p_attempt: "22222222-2222-4222-8222-000000000001", p_subscription: "sub_000000000001", p_renews_at: "2026-12-28T00:00:00.000Z", p_taxes: ["US-TX/sales_tax"],
    }]]);
    S.rpc = [];
    S.previewTax = 0;
    expect(await start({ request: REQUEST.replace("4", "6"), place: "US-NY", name: "New York" })).toEqual({ status: "done" });
    expect(S.rpc).toEqual([]);
  });

  it("emails an owner in British Columbia about PST, who pays GST already", async () => {
    S.subs = [subscriber("CA", "BC", { renews: at("2026-12-28T00:00:00Z"), invoice: { total_taxes: [taxLine(245, "CA/gst"), taxLine(0, "CA-BC/pst")] } })];
    S.preview = [[245, "CA/gst"], [343, "CA-BC/pst"]];
    expect(await start({ place: "CA-BC", name: "British Columbia" })).toEqual({ status: "done" });
    expect(S.rpc.filter(([fn]) => fn.startsWith("owe_")).map(([, args]) => args.p_taxes)).toEqual([["CA-BC/pst"]]);
  });
});

describe("while billing is switched off", () => {
  const switchOff = () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_live_unit");
    vi.stubEnv("HONE_BILLING_ACCOUNT_ID", "acct_unit");
    for (const name of ["HONE_BILLING_RUNTIME_ENABLED", "HONE_SELF_SERVE_CHECKOUT_ENABLED"]) vi.stubEnv(name, "false");
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", "");
  };
  const STILL_STARTS = "Stripe still begins a planned start on its day, and no owner is emailed.";
  const calls = () => [create, update, stripe.tax.registrations.list, stripe.tax.settings.retrieve, stripe.subscriptions.list, stripe.invoices.createPreview, stripe.invoices.retrieve].flatMap((fn) => vi.mocked(fn as never as typeof create).mock.calls);

  it("a live key alone starts and ends nothing, and Stripe is not even asked", async () => {
    switchOff();
    S.registrations = [{ ...registration("US-TX", "active", at("2026-11-02T06:00:00Z")), livemode: true }];
    const answers = [await start({ place: "US-NY", name: "New York" }), await end()];
    expect([calls(), S.audit, S.rpc]).toEqual([[], [], []]);
    answers.push(await emailOwnersAction({ request: REQUEST, place: "US-TX" }));
    expect(answers).toEqual([{ status: "off" }, { status: "off" }, { status: "off" }]);
    expect(calls()).toEqual([]);
  });

  it("the page offers no button, says why, and promises no email", async () => {
    switchOff();
    S.settings.livemode = true;
    S.registrations = [{ ...registration("US-TX", "active", at("2026-11-02T06:00:00Z")), livemode: true }];
    S.subs = [subscriber("US", "TX", { taxOn: false, sub: { livemode: true } })];
    const { doc, text, rows } = await page();
    expect(text).toContain("Billing is switched off here, so collecting cannot be started or ended.");
    expect(rows("Where Hone collects")).toEqual([["Texas", "Sales tax", "Since November 2, 2026", "1 studio, 0 charged tax"]]);
    expect(rows("To correct")[0]).toContain("Billing is switched off here, so Hone does not turn it on and emails nobody.");
    expect(doc.querySelector('a[href^="/admin/taxes/"]')).toBeNull();
    expect(text).not.toContain(STILL_STARTS);
  });

  it("the page warns that a planned start still begins", async () => {
    switchOff();
    S.settings.livemode = true;
    S.registrations = [{ ...registration("CA-SK", "scheduled", at("2027-02-01T06:00:00Z")), livemode: true }];
    expect((await page()).text).toContain(STILL_STARTS);
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    expect((await page()).text).not.toContain(STILL_STARTS);
  });

  it("the pages behind the buttons show the same sentence and no form, without asking Stripe", async () => {
    switchOff();
    const { default: StartPage } = await import("@/app/admin/taxes/new/page");
    const { default: EndPage } = await import("@/app/admin/taxes/[registration]/page");
    for (const element of [await StartPage(), await EndPage({ params: Promise.resolve({ registration: "taxreg_USTXactive" }) })]) {
      const html = renderToStaticMarkup(element);
      expect(html).toContain("Billing is switched off here, so collecting cannot be started or ended.");
      expect(html).toContain("<h1");
      expect(html).not.toContain("<form");
    }
    expect(calls()).toEqual([]);
  });
});

describe("the emails before the first tax", () => {
  const soon = at("2026-12-28T00:00:00Z");
  const waiting = "The emails for Texas are not ready";
  beforeEach(() => { S.previewTax = 323; S.subs = [subscriber("US", "TX", { renews: soon }), subscriber("US", "TX", { renews: soon + 86_400 })]; });

  it("are owed as well when Stripe took the start but its answer never came, and when it has the entry already", async () => {
    create.mockImplementationOnce(async (params: Any) => { S.registrations.push(registration("US-TX", "active", 1)); throw new Stripe.errors.StripeConnectionError({ type: "api_error", message: "timeout " + params.country }); });
    expect(await start()).toEqual({ status: "unknown" });
    expect(owed()).toBe("12");
    expect((await page()).text).toContain(waiting);
    expect(await start()).toEqual({ status: "exists" });
    expect(owed()).toBe("1212");
    expect(create).toHaveBeenCalledTimes(1);
    expect((await page()).text).not.toContain(waiting);
  });

  it.each([["the database does not take them", "notices", ""], ["Stripe does not say the tax of one studio", "sub_000000000001", "2"]])("when %s, that is said and stays on the page until a new try works", async (_what, down, others) => {
    S.down = [down];
    expect(await start()).toEqual({ status: "unannounced" });
    if (others) expect(owed()).toBe(others);
    expect(lines("tax_collection_started")).toEqual(["started", "succeeded"]);
    S.down = [];
    const before = await page();
    expect(before.text).toContain(waiting);
    expect([...before.doc.querySelectorAll('[role="alert"] button')].map((b) => b.textContent)).toEqual(["Try again"]);
    S.down = [down];
    expect(await emailOwnersAction({ request: REQUEST, place: "US-TX" })).toEqual({ status: "unannounced" });
    S.down = [];
    S.rpc = [];
    expect(await emailOwnersAction({ request: REQUEST, place: "US-TX" })).toEqual({ status: "done" });
    expect(owed()).toBe("12");
    const after = await page();
    expect(after.text).not.toContain(waiting);
    expect(after.rows("History").map((row) => row[0])).toEqual(["Start in Texas, from now"]);
  });

  it("stay on the page however many changes elsewhere come after them", async () => {
    S.down = ["notices"];
    expect(await start()).toEqual({ status: "unannounced" });
    S.down = [];
    S.audit.push(...Array.from({ length: 300 }, (_, i) => ({ ...S.audit[0], action: "tax_collection_ended", outcome: "succeeded", target_id: "US-NY", request_id: "r" + i })));
    expect((await page()).text).toContain(waiting);
  });

  it("a new try is refused for anyone else, for a place Stripe does not take, and where nothing is collected", async () => {
    expect(await emailOwnersAction({ request: REQUEST, place: "US-TX" })).toEqual({ status: "changed" });
    expect(await emailOwnersAction({ request: REQUEST, place: "US-OR" })).toEqual({ status: "changed" });
    S.registrations = [registration("US-TX", "active", 1)];
    S.user = { id: ADMIN.id, email: "owner@example.invalid" };
    expect(await emailOwnersAction({ request: REQUEST, place: "US-TX" })).toEqual({ status: "refused", said: "Not authorized." });
    expect(owed()).toBe("");
  });

  it("nothing is waiting for a start Stripe refused, or once collection ended", async () => {
    create.mockImplementationOnce(refusal("There's a conflicting registration."));
    await start();
    S.registrations = [registration("US-TX", "active", 1)];
    expect((await page()).text).not.toContain(waiting);
    S.registrations = [];
    S.down = ["notices"];
    await start({ request: REQUEST.replace("4", "8") });
    S.registrations = [registration("US-TX", "expired", 1, 2)];
    expect((await page()).text).not.toContain(waiting);
  });
});

describe("a renewal close to the start", () => {
  const hour = 3600, now = NOW.getTime() / 1000;
  const renewing = (renews: number, over: Any = {}) => subscriber("US", "TX", { renews, ...over });

  it("is refused when a studio there would pay the tax in 23 hours, with nothing sent to Stripe and the first day after it, and allowed at 25 hours", async () => {
    S.subs = [renewing(now + 23 * hour)];
    expect(await start()).toEqual({ status: "soon", day: "2026-12-26" });
    expect(await start({ day: "2026-12-25" })).toEqual({ status: "soon", day: "2026-12-26" });
    expect([create.mock.calls, S.audit, S.rpc]).toEqual([[], [], []]);
    S.subs = [renewing(now + 25 * hour)];
    expect(await start()).toEqual({ status: "done" });
  });

  it("does not block a planned start that comes after it", async () => {
    S.subs = [renewing(now + 23 * hour)];
    expect(await start({ day: "2026-12-26" })).toEqual({ status: "done" });
  });

  it("many studios that renew on different days never block a place, because a later start always works", async () => {
    S.subs = Array.from({ length: 62 }, (_, i) => renewing(now + hour + i * 12 * hour));
    expect(await start()).toEqual({ status: "soon", day: "2026-12-25" });
    for (const [i, day] of ["2026-12-25", "2027-01-05", "2027-03-14"].entries()) {
      S.registrations = [];
      expect(await start({ request: REQUEST.replace("4", String(i)), day })).toEqual({ status: "done" });
    }
  });

  it("is refused while the invoice of a renewal is still a draft, because Stripe would add the tax to it", async () => {
    S.subs = [renewing(at("2027-01-24T07:00:00Z"), { invoice: { status: "draft", created: now - 1800 } })];
    expect(await start()).toEqual({ status: "soon", day: "2026-12-25" });
    expect(await start({ day: "2026-12-25" })).toEqual({ status: "done" });
    S.registrations = [];
    create.mockClear();
    expect(await start()).toEqual({ status: "soon", day: "2026-12-25" });
    expect(create).not.toHaveBeenCalled();
    S.subs = [renewing(at("2027-01-24T07:00:00Z"))];
    expect(await start()).toEqual({ status: "done" });
  });

  it.each([
    ["Stripe could not finish", { created: now - 600, last_finalization_error: { code: "tax_calculation_failed" } }], ["is still a draft long after the renewal", { created: now - 3 * hour }],
  ])("no start at all while an invoice %s, because it could carry the tax whenever it is finished", async (_what, invoice) => {
    S.subs = [renewing(at("2027-01-20T00:00:00Z"), { invoice: { status: "draft", ...invoice } })];
    for (const day of ["now", "2026-12-25", "2027-03-14"]) expect(await start({ day })).toEqual({ status: "draft" });
    expect([create.mock.calls, S.audit, S.rpc]).toEqual([[], [], []]);
    expect((await page()).rows("To correct").map((row) => row.slice(0, 2))).toEqual([["Studio A", "Stripe could not finish the last invoice, so nobody was charged. Open it to see why."]]);
    S.subs = [renewing(at("2027-01-20T00:00:00Z"), { invoice: { status: "draft", ...invoice, automatic_tax: { enabled: false } } })];
    expect(await start({ day: "2026-12-25" })).toEqual({ status: "done" });
  });

  it("is refused less than 2 hours after a renewal, now, on the day of the next one and months later, but not after a purchase", async () => {
    S.subs = [renewing(at("2027-01-24T11:00:00Z"))];
    expect(await start()).toEqual({ status: "soon", day: "2026-12-25" });
    S.subs = [renewing(at("2026-12-27T05:00:00Z"))];
    expect(await start({ day: "2026-12-27" })).toEqual({ status: "soon", day: "2026-12-28" });
    S.subs = [renewing(at("2027-01-31T04:30:00Z"))];
    expect(await start({ day: "2027-03-31" })).toEqual({ status: "soon", day: "2027-04-01" });
    expect(create).not.toHaveBeenCalled();
    S.subs = [renewing(at("2027-01-24T11:00:00Z"), { sub: { start_date: at("2026-12-24T11:00:00Z") } })];
    expect(await start()).toEqual({ status: "done" });
  });

  it("looks only at studios there that Stripe would tax", async () => {
    S.subs = [
      subscriber("US", "NY", { renews: now + hour }), renewing(now + hour, { sub: { cancel_at_period_end: true } }), renewing(now + hour, { taxOn: false }),
    ];
    expect(await start()).toEqual({ status: "done" });
  });

  it("is refused when Stripe does not say whether the last invoice is a draft", async () => {
    S.subs = [renewing(at("2027-01-20T00:00:00Z"), { sub: { latest_invoice: null } })];
    expect(await start()).toEqual({ status: "unread" });
    expect([create.mock.calls, S.audit]).toEqual([[], []]);
  });
});

describe("ending", () => {
  beforeEach(() => { S.registrations = [registration("US-TX", "active", at("2026-11-02T06:00:00Z")), registration("CA-SK", "scheduled", at("2027-02-01T06:00:00Z"))]; });

  it("ends now or on a later day, with the line written first", async () => {
    expect(await end()).toEqual({ status: "done" });
    expect(await end({ day: "2027-01-10" })).toEqual({ status: "done" });
    expect(update.mock.calls.map(([id, params]) => [id, params])).toEqual([["taxreg_USTXactive", { expires_at: "now" }], ["taxreg_USTXactive", { expires_at: at("2027-01-10T06:00:00Z") }]]);
    expect(S.order.slice(0, 3)).toEqual(["audit:started", "stripe", "audit:succeeded"]);
    expect(S.audit[1]).toMatchObject({ action: "tax_collection_ended", metadata: { place: "Texas", before: "since November 2, 2026", after: "ended now", reason: "Stopped selling there" } });
  });

  it("cancels a planned start by moving it up and ending it a second later, so the place is free again at once", async () => {
    expect(await end({ registration: "taxreg_CASKscheduled", state: "coming", day: "", name: "Saskatchewan" })).toEqual({ status: "done" });
    const soon = NOW.getTime() / 1000 + 20;
    expect(update.mock.calls[0].slice(0, 2)).toEqual(["taxreg_CASKscheduled", { active_from: soon, expires_at: soon + 1 }]);
    expect(update.mock.calls[0][2].idempotencyKey).toMatch(new RegExp(`-${soon}$`));
    expect(S.audit[1]).toMatchObject({ metadata: { after: "canceled before it started" } });
  });

  it("changes nothing when the entry is no longer what the page showed", async () => {
    expect(await end({ registration: "taxreg_CASKscheduled", state: "active", name: "Saskatchewan" })).toEqual({ status: "changed" });
    expect(await end({ registration: "taxreg_gone" })).toEqual({ status: "changed" });
    S.registrations = [registration("US-TX", "expired", 1, 2, "taxreg_USTXactive")];
    expect(await end()).toEqual({ status: "changed" });
    expect(await end({ name: "Tex" })).toEqual({ status: "changed" });
    expect([update.mock.calls, S.audit]).toEqual([[], []]);
  });
});

const page = async () => {
  const { default: Page } = await import("@/app/admin/taxes/page");
  const doc = new DOMParser().parseFromString(renderToStaticMarkup(await Page()), "text/html");
  const section = (title: string) => [...doc.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === title);
  return { doc, text: doc.body.textContent!, rows: (title: string) => [...(section(title)?.querySelectorAll("li") ?? [])].map((li) => [...li.querySelectorAll("span, a")].filter((el) => !el.children.length).map((el) => el.textContent)) };
};

describe("the overview", () => {
  it("keeps apart where Hone collects, what starts later and what ended, and says who was really charged tax", async () => {
    S.registrations = [
      registration("US-TX", "active", at("2026-11-02T06:00:00Z")), registration("CA", "active", at("2026-12-01T05:00:00Z"), at("2027-01-31T05:00:00Z")),
      registration("CA-SK", "scheduled", at("2027-02-01T06:00:00Z")), registration("US-NY", "expired", at("2026-10-01T04:00:00Z"), at("2026-11-01T04:00:00Z")),
      registration("CA-QC", "scheduled", at("2027-03-01T05:00:00Z"), at("2027-03-01T05:00:01Z")),
    ];
    S.subs = [subscriber("US", "TX", { tax: 323 }), subscriber("US", "TX"), subscriber("CA", "SK")];
    const { doc, text, rows } = await page();
    expect(rows("Where Hone collects")).toEqual([
      ["Texas", "Sales tax", "Since November 2, 2026", "2 studios, 1 charged tax", "End"],
      ["Canada", "GST and HST", "Since December 1, 2026, ends January 31, 2027", "1 studio, 0 charged tax", "End"],
    ]);
    expect(rows("Starts later")).toEqual([["Saskatchewan", "PST", "Starts February 1, 2027", "1 studio, 0 charged tax", "Cancel"]]);
    expect(doc.querySelector("details")!.textContent).toBe("Ended (2)New YorkSales taxOctober 1, 2026 to November 1, 2026QuebecQSTCanceled before it started");
    expect(text).toContain("It does not register Hone with a government, and ending it here does not end that registration.");
    expect(text).toContain("Head officeColorado, United States");
    expect(text).toContain("Stripe test account");
    expect(text).not.toContain("To correct");
  });

  it("with no entry it says that no tax is collected, and names each invoice that needs a correction", async () => {
    S.subs = [
      subscriber("US", "TX", { taxOn: false }), subscriber("US", "TX", { invoice: { status: "draft", last_finalization_error: { code: "customer_tax_location_invalid" } } }),
      subscriber("US", "TX", { invoice: { automatic_tax: { enabled: false } } }), subscriber("US", "TX", { invoice: { status: "draft", created: NOW.getTime() / 1000 - 1800 } }), subscriber("US", "TX"),
      subscriber("US", "TX", { sub: { metadata: {}, automatic_tax: { enabled: false } } }),
    ];
    const { doc, text, rows } = await page();
    expect(text).toContain("Hone collects no tax");
    expect(rows("To correct").map(([name, problem]) => [name, problem?.split(/[.,]/)[0]])).toEqual([
      ["Studio B", "Stripe could not finish the last invoice"], ["Studio C", "The last invoice was charged while tax was off"], ["Studio A", "Tax is off for this subscription"],
    ]);
    expect([...doc.querySelectorAll('a[href^="https://dashboard.stripe.com/"]')].map((a) => a.getAttribute("href"))).toEqual(["https://dashboard.stripe.com/test/invoices/in_000000000002", "https://dashboard.stripe.com/test/invoices/in_000000000003"]);
  });

  const off = (reason: string | null, sub: Any = {}) => ({ sub: { automatic_tax: { enabled: false, disabled_reason: reason }, ...sub } });

  it("says why tax is off, what Hone does about it, and only while a renewal is coming", async () => {
    const paidWithoutTax = { automatic_tax: { enabled: false } };
    S.subs = [
      subscriber("US", "TX", off("requires_location_inputs")), subscriber("US", "TX", { ...off(null), invoice: paidWithoutTax }),
      subscriber("US", "TX", off(null, { cancel_at_period_end: true })), subscriber("US", "TX", { ...off(null, { cancel_at_period_end: true }), invoice: paidWithoutTax }),
    ];
    const does = "Hone turns it on before the renewal, or emails the owner when the address is missing.";
    const charged = "The last invoice was charged while tax was off. Ask the accountant if tax is owed on it.";
    expect((await page()).rows("To correct")).toEqual([
      ["Studio D", charged, "Open in Stripe"],
      ["Studio B", charged, "Tax is off for this subscription.", does, "Renews January 20, 2027", "Open in Stripe"],
      ["Studio A", "Stripe turned tax off because the billing address gives no place.", does, "Renews January 20, 2027"],
    ]);
  });

  it("promises no email for a subscription without a studio, and opens it in Stripe", async () => {
    S.noStudio = true;
    S.subs = [subscriber("US", "TX", off("requires_location_inputs"))];
    expect((await page()).rows("To correct")).toEqual([[
      "Studio not found", "Stripe turned tax off because the billing address gives no place.", "No studio in Hone has this subscription, so nobody is emailed.", "Renews January 20, 2027", "Open in Stripe",
    ]]);
  });

  it("shows the first five to correct, money first, and keeps the others one press away", async () => {
    S.subs = [...Array.from({ length: 7 }, (_, i) => subscriber("US", "TX", { ...off(null), renews: at("2027-01-20T00:00:00Z") - i * 86_400 })), subscriber("US", "TX", { invoice: { status: "draft", last_finalization_error: { code: "x" } } })];
    const { doc, rows } = await page();
    expect(rows("To correct").map((row) => row[0]!.slice(-1)).join("")).toBe("HGFEDCBA");
    const more = doc.querySelector("details")!;
    expect([more.querySelector("summary")!.textContent, more.querySelectorAll("li").length, more.hasAttribute("open")]).toEqual(["Show 3 more", 3, false]);
  });

  it.each([["US", "DE", "Delaware, United States"], ["US", "CO", "Colorado, United States"], ["CA", "ON", "Ontario, Canada"], ["US", "ZZ", "ZZ, United States"]])("names the head office in %s %s", async (country, state, says) => {
    (S.settings.head_office as Any).address = { country, state };
    expect((await page()).text).toContain("Head office" + says);
  });

  it.each([
    ["registrations", "Where Hone collects is unknown right now.", "Hone collects no tax"], ["settings", "The settings are unknown right now.", "On for every new subscription"],
    ["subscriptions", "So invoices that need a correction may be missing here.", "charged tax"], ["history", "The history could not be read", "No changes from Hone yet."],
  ])("a failed read of the %s is unknown, never none", async (what, says, never) => {
    S.registrations = what === "registrations" ? [] : [registration("US-TX", "active", 1)];
    S.down = [what];
    const { doc, text } = await page();
    expect(text).toContain(says);
    expect(text).not.toContain(never);
    expect(doc.querySelector('a[href="/admin/taxes/new"]') === null).toBe(what === "registrations" || what === "subscriptions");
  });

  it("warns that the simplified registration collects nothing while the head office is in Canada", async () => {
    const simplified = { ...registration("CA", "active", at("2026-12-01T05:00:00Z")), country_options: { ca: { type: "simplified" } } };
    const office = (country: string) => { (S.settings.head_office as Any).address = { country, state: country === "CA" ? "ON" : "CO" }; };
    const warning = "Stripe adds no GST or HST";
    S.registrations = [simplified];
    expect((await page()).text).not.toContain(warning);
    office("CA");
    expect((await page()).text).toContain(warning);
    S.registrations = [registration("CA", "active", at("2026-12-01T05:00:00Z"))];
    expect((await page()).text).not.toContain(warning);
    S.registrations = [{ ...simplified, status: "expired", expires_at: at("2026-12-20T05:00:00Z") }];
    expect((await page()).text).not.toContain(warning);
  });

  it("warns when Stripe Tax is not ready or a default is not what Hone was built for", async () => {
    expect((await page()).doc.querySelector('[role="alert"]')).toBeNull();
    S.settings = { ...S.settings, status: "pending", status_details: { pending: { missing_fields: ["head_office"] } }, head_office: null };
    expect((await page()).text).toContain("Stripe Tax is not ready");
    S.settings = { ...S.settings, defaults: { tax_code: "txcd_10000000", tax_behavior: "exclusive" } };
    expect((await page()).text).toContain("A default in Stripe changed");
  });

  it("shows who changed what and why, one line per change, and that an unanswered one is not known", async () => {
    await start({ day: "2027-01-03" });
    create.mockImplementationOnce(() => { throw new Error("timeout"); });
    await start({ place: "US-NY", name: "New York", reason: "Registered in New York" });
    await start({ place: "US-OH", name: "Ohio", reason: "Registered in Ohio" });
    expect(new Set(create.mock.calls.map(([, options]) => options.idempotencyKey)).size).toBe(3);
    const { rows } = await page();
    expect(rows("History").map((row) => row.slice(0, 3))).toEqual([
      ["Start in Ohio, from now", "Registered in Ohio", ""], ["Start in New York, from now", "Registered in New York", "No answer from Stripe"], ["Start in Texas, from January 3, 2027", "Registered in Texas", ""],
    ]);
    expect(rows("History").every((row) => row.includes("op@example.invalid"))).toBe(true);
  });

  it("more than 1,000 subscriptions are a list it could not read, never a complete one", async () => {
    S.subs = Array.from({ length: 1000 }, () => subscriber("US", "TX", { tax: 323 }));
    expect((await page()).text).not.toContain("The studios could not be read");
    S.subs.push(subscriber("US", "NY", { ...off(null) }));
    const { doc, text } = await page();
    expect(text).toContain("The studios could not be read");
    expect(doc.querySelector('a[href="/admin/taxes/new"]')).toBeNull();
    expect(await start()).toEqual({ status: "unread" });
    expect([create.mock.calls, S.audit]).toEqual([[], []]);
  });

  it("without a key it reads nothing and offers nothing", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "");
    const { doc, text } = await page();
    expect(text).toContain("Hone has no Stripe key for its subscriptions here");
    expect(doc.querySelector("a")).toBeNull();
  });
});

describe("the form", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const set = async (el: Element, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  const press = async (el: Element) => act(async () => { (el as HTMLElement).click(); });
  async function mount(props: Any) {
    const { TaxChangeForm } = await import("@/app/admin/taxes/tax-change-form");
    const host = document.body.appendChild(document.createElement("div"));
    const studios = [{ name: "Studio A", country: "US", state: "TX", renews: "January 20, 2027" }, { name: "Studio B", country: "US", state: "NY", renews: null }, { name: "Studio C", country: "CA", state: "ON", renews: null }];
    await act(async () => createRoot(host).render(createElement(TaxChangeForm, { request: REQUEST, studios, ...props } as never)));
    const button = (name: string) => [...host.querySelectorAll("button")].filter((b) => b.textContent === name).at(-1)!;
    return { host, button, alert: () => host.querySelector('[role="alert"]')?.textContent };
  }

  it("asks for each part in turn, shows the studios it touches, and sends only after the name is typed", async () => {
    const { host, button, alert } = await mount({ mode: "start" });
    const steps: Array<[string, () => Promise<void>]> = [
      ["Choose a place.", () => set(host.querySelector("select")!, "CA")], ["Choose the kind Hone is registered for.", () => set(host.querySelector("select")!, "US-TX")],
      ["Choose when.", () => press(host.querySelector('input[value="now"]')!)], ["Write down why.", () => set(host.querySelector("#reason")!, "Registered in Texas")],
    ];
    for (const [message, fix] of steps) {
      await press(button("Start collecting"));
      expect(alert()).toBe(message);
      expect(host.querySelector('[role="alertdialog"]')).toBeNull();
      await fix();
    }
    expect(host.querySelector('[aria-labelledby="affected"]')!.textContent).toBe("1 studio in TexasStudio ARenews January 20, 2027");
    await press(button("Start collecting"));
    const dialog = host.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Start collecting sales tax in Texas now?");
    expect(dialog.textContent).toContain("This affects 1 studio today.");
    await press(button("Start collecting"));
    expect(alert()).toBe("Type the name exactly as it is written.");
    expect(create).not.toHaveBeenCalled();
    await set(dialog.querySelector("input")!, "Texas");
    await press(button("Start collecting"));
    expect(create).toHaveBeenCalledTimes(1);
    expect(S.pushed).toEqual(["/admin/taxes"]);
  });

  const askFor = async (form: Awaited<ReturnType<typeof mount>>) => {
    await set(form.host.querySelector("select")!, "US-TX");
    await press(form.host.querySelector('input[value="now"]')!);
    await set(form.host.querySelector("#reason")!, "Registered in Texas");
    await press(form.button("Start collecting"));
    await set(form.host.querySelector('[role="alertdialog"] input')!, "Texas");
    await press(form.button("Start collecting"));
  };

  it("fills in the first day that works when a studio renews too soon, and that day goes through", async () => {
    S.subs = [subscriber("US", "TX", { renews: NOW.getTime() / 1000 + 3600 })];
    const form = await mount({ mode: "start" });
    await askFor(form);
    expect(form.alert()).toBe("A studio there renews too close to this start, so its owner could not hear about the tax in time. The first day that works is December 25, 2026. It is filled in.");
    expect(form.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(form.host.querySelector<HTMLInputElement>('input[type="date"]')!.value).toBe("2026-12-25");
    await press(form.button("Start collecting"));
    await press(form.button("Start collecting"));
    expect(create.mock.calls[0][0].active_from).toBe(at("2026-12-25T06:00:00Z"));
    expect(S.pushed).toEqual(["/admin/taxes"]);
  });

  it("goes to the overview, which names the missing emails, when only those failed", async () => {
    S.subs = [subscriber("US", "TX", { renews: at("2026-12-28T00:00:00Z") })];
    S.previewTax = 323;
    S.down = ["notices"];
    await askFor(await mount({ mode: "start" }));
    expect(S.pushed).toEqual(["/admin/taxes"]);
  });

  it("the button for the emails says when a new try fails again", async () => {
    S.registrations = [registration("US-TX", "active", 1)];
    S.subs = [subscriber("US", "TX", { renews: at("2026-12-28T00:00:00Z") })];
    S.previewTax = 323;
    S.down = ["notices"];
    const { EmailsWaiting } = await import("@/app/admin/taxes/emails-waiting");
    const host = document.body.appendChild(document.createElement("div"));
    await act(async () => createRoot(host).render(createElement(EmailsWaiting, { request: REQUEST, place: "US-TX", name: "Texas", on: true })));
    await press(host.querySelector("button")!);
    expect(host.textContent).toContain("Still not ready. Try again in a few minutes.");
  });

  it("says that no studio pays there yet, and never counts to zero", async () => {
    const { host, button } = await mount({ mode: "start" });
    await set(host.querySelector("select")!, "US-OH");
    await press(host.querySelector('input[value="now"]')!);
    await set(host.querySelector("#reason")!, "Registered in Ohio");
    await press(button("Start collecting"));
    const asked = host.querySelector('[role="alertdialog"]')!.textContent;
    expect(asked).toContain("No studio pays from Ohio yet.");
    expect(asked).not.toMatch(/\b0 studios/);
  });

  it("offers no pause when it ends, and says so", async () => {
    const ending = await mount({ mode: "end", registration: "taxreg_USTXactive", place: "US-TX" });
    await press(ending.host.querySelector('input[value="day"]')!);
    expect(ending.host.querySelector<HTMLInputElement>('input[type="date"]')!.min).toBe("2026-12-25");
    await set(ending.host.querySelector("#reason")!, "x");
    await press(ending.button("Stop collecting"));
    expect(ending.host.querySelector('[role="alertdialog"]')!.textContent).toContain("Stop collecting sales tax in Texas on December 25, 2026?");
    expect(ending.host.querySelector('[role="alertdialog"]')!.textContent).toContain("It cannot be paused or undone, only added again.");
  });

  it("asks for no date when a start is canceled", async () => {
    S.registrations = [registration("CA-SK", "scheduled", at("2027-02-01T06:00:00Z"))];
    const canceling = await mount({ mode: "cancel", registration: "taxreg_CASKscheduled", place: "CA-SK" });
    expect(canceling.host.querySelector('input[type="radio"], input[type="date"]')).toBeNull();
    await set(canceling.host.querySelector("#reason")!, "Not registered yet");
    await press(canceling.button("Cancel the start"));
    await set(canceling.host.querySelector('[role="alertdialog"] input')!, "Saskatchewan");
    const asked = canceling.host.querySelector('[role="alertdialog"]')!.textContent;
    expect(asked).toContain("No tax is collected there. To collect later, start again.");
    await press(canceling.button("Cancel the start"));
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("the pages behind it", () => {
  const load = async (id: string) => (await import("@/app/admin/taxes/[registration]/page")).default({ params: Promise.resolve({ registration: id }) });
  it("wait when the studios cannot be read, because who is affected is shown before anything changes", async () => {
    S.registrations = [registration("US-TX", "active", at("2026-11-02T06:00:00Z"))];
    S.down = ["subscriptions"];
    const { default: StartPage } = await import("@/app/admin/taxes/new/page");
    for (const element of [await StartPage(), await load("taxreg_USTXactive")]) {
      const html = renderToStaticMarkup(element);
      expect(html).toContain("so this waits.");
      expect(html).not.toContain("<form");
    }
  });
  it("do not exist for an entry that is over, unknown or made in Stripe for another country", async () => {
    S.registrations = [registration("US-TX", "expired", 1, 2), { id: "taxreg_de", country: "DE", country_options: { de: { type: "standard" } }, status: "active", active_from: 1, expires_at: null, livemode: false }];
    for (const id of ["taxreg_USTXexpired", "taxreg_de", "taxreg_none", "../x"]) await expect(load(id)).rejects.toThrow("NOT_FOUND");
  });
});

it("reads and changes nothing of another mode than the key's", async () => {
  S.registrations = [{ ...registration("US-TX", "active", 1), livemode: true }];
  expect((await page()).text).toContain("Where Hone collects is unknown right now.");
  expect(await start()).toEqual({ status: "unread" });
});

it("[seed 7001] simultaneous tax starts and stops send identical Stripe keys and parameters", async () => {
  const results = await replayPair(() => start());
  expect(results).toEqual([{ status: "done" }, { status: "done" }]);
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
  expect(create.mock.calls[0][1].idempotencyKey).toContain(REQUEST);
  S.registrations = [registration("US-TX", "active", at("2026-11-02T06:00:00Z"))];
  expect(await replayPair(() => end())).toEqual([{ status: "done" }, { status: "done" }]);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls[0]).toEqual(update.mock.calls[1]);
  expect(update.mock.calls[0][2].idempotencyKey).toContain(REQUEST);
  expect(update.mock.calls[0][2].idempotencyKey).not.toBe(create.mock.calls[0][1].idempotencyKey);
});

it("[seed 7101] two owner notice retries address the same invoice and tax", async () => {
  S.previewTax = 323;
  S.subs = [subscriber("US", "TX", { renews: at("2026-12-28T00:00:00Z") })];
  S.down = ["notices"];
  expect(await start()).toEqual({ status: "unannounced" });
  S.down = [];
  S.rpc = [];
  const pair = await replayPair(() => emailOwnersAction({ request: REQUEST, place: "US-TX" }));
  expect(pair.every(r => r.status === "done")).toBe(true);
  const claims = S.rpc.filter(([name]) => name === "owe_hone_tax_start");
  expect(claims).toHaveLength(2);
  expect(claims[0]).toEqual(claims[1]);
});
