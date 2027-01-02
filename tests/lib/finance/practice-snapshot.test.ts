import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[] | null>,
  asked: [] as { table: string; studio: unknown }[],
  money: { ok: true, jurisdiction: { country: "CA", currency: "cad" } } as unknown,
}));

/** The PostgREST calls these reads make, over rows in memory. An unknown filter throws instead of being ignored. */
const db = {
  from(table: string) {
    const keep: ((r: Row) => boolean)[] = [];
    const sort: string[] = [];
    let [first, last] = [0, 999];
    const asked = { table, studio: undefined as unknown };
    h.asked.push(asked);
    const time = (v: unknown) => Date.parse(v as string);
    const q: Record<string, unknown> = {
      select: () => q,
      returns: () => q,
      order: (c: string) => (sort.push(c), q),
      eq: (c: string, v: unknown) => (c === "studio_id" && (asked.studio = v), keep.push((r) => r[c] === v), q),
      is: (c: string, v: unknown) => (keep.push((r) => (r[c] ?? null) === v), q),
      in: (c: string, v: unknown[]) => (keep.push((r) => v.includes(r[c])), q),
      gte: (c: string, v: string) => (keep.push((r) => time(r[c]) >= time(v)), q),
      lt: (c: string, v: string) => (keep.push((r) => time(r[c]) < time(v)), q),
      or: (text: string) => {
        const m = /^starts_at\.gt\."(.+?)",and\(starts_at\.eq\."(.+?)",id\.gt\."(.+?)"\)$/.exec(text);
        if (!m) throw new Error("unsupported or(): " + text);
        keep.push((r) => time(r.starts_at) > time(m[1]) || (time(r.starts_at) === time(m[2]) && String(r.id) > m[3]!));
        return q;
      },
      limit: (n: number) => ((last = Math.min(last, first + n - 1)), q),
      range: (a: number, b: number) => (([first, last] = [a, Math.min(b, a + 999)]), q),
      then: (done: (r: unknown) => unknown, no: (e: unknown) => unknown) => {
        const rows = table in h.tables ? h.tables[table] : [];
        const by = (a: Row, b: Row) => sort.reduce((n, c) => n || (String(a[c]) < String(b[c]) ? -1 : String(a[c]) > String(b[c]) ? 1 : 0), 0);
        const answer = rows ? { data: rows.filter((r) => keep.every((k) => k(r))).sort(by).slice(first, last + 1), error: null } : { data: null, error: { message: "offline" } };
        return Promise.resolve(answer).then(done, no);
      },
    };
    return q;
  },
} as unknown as SupabaseClient;

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href: String(href) }, children as never), useLinkStatus: () => ({ pending: false }) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => h.money }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));

const { loadPracticeSnapshot, practiceSnapshotView } = await import("@/lib/finance/practice-snapshot");
const { loadBookedAhead, loadWeekSoFar } = await import("@/lib/finance/booked-ahead");
const { loadOverview } = await import("@/lib/business-analytics/server/overview-read");

const { loadStatementView } = await import("@/lib/finance/statement-read");
const { bucketMethodBreakdown, bucketMoneySummary } = await import("@/lib/finance/statement-methods");
const { formatStatementMoney } = await import("@/lib/finance/statement-money");
const { StatementView } = await import("@/app/(app)/financials/statement/statement-view");

const S = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const studio = { id: S, timezone: "America/Toronto" };
/** Wednesday, November 18, 2026, 1 pm in Toronto. The week is November 15 to 21. */
const NOW = new Date("2026-11-18T18:00:00Z");
const TODAY = "2026-11-18T15:00:00Z";
const MONDAY = "2026-11-16T15:00:00Z";
const EARLIER = "2026-11-03T15:00:00Z";

const add = (table: string, ...rows: Row[]) => void (h.tables[table] ??= []).push(...rows);
const visit = (id: string, starts_at: string, over: Row = {}) => {
  const row: Row = { id, studio_id: S, client_id: "c-" + id, practitioner_id: "p1", service_id: "sv", starts_at, status: "completed", duration_minutes: 60, ...over };
  add("appointments", { ...row, service: (h.tables.services ?? []).find((s) => s.id === row.service_id) ?? null, client: null });
};
const settled = (appointment_id: string, amount_cents: number | null, over: Row = {}) =>
  add("appointment_settlements", { id: "st-" + appointment_id + h.tables.appointment_settlements?.length, studio_id: S, appointment_id, method: "paid_cash", amount_cents, currency: "cad", quoted_amount_cents: amount_cents, superseded_at: null, ...over });
const card = (appointment_id: string, amount_cents: number, over: Row = {}) =>
  add("payment_charge_attempts", {
    id: "pay-" + appointment_id + (h.tables.payment_charge_attempts?.length ?? 0), studio_id: S, appointment_id, session_id: null, visit_bill_id: null, charge_reason: "session_payment", status: "succeeded", amount_cents, currency: "cad",
    refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_livemode: true, stripe_payment_intent_id: "pi", ...over,
  });
const bill = (appointment_id: string, total_cents: number, over: Row = {}) => add("visit_bills", { appointment_id, studio_id: S, total_cents, currency: "cad", superseded_at: null, ...over });
const external = (appointment_id: string, method: string, amount_cents: number, over: Row = {}) => add("visit_external_payments", { id: `ex-${appointment_id}-${method}`, studio_id: S, appointment_id, method, amount_cents, currency: "cad", state: "confirmed", ...over });
const refund = (appointment_id: string, amount_cents: number, over: Row = {}) =>
  add("payment_refunds", { id: "rf-" + appointment_id, studio_id: S, appointment_id, stripe_refund_id: null, external_payment_id: null, attempt_id: null, amount_cents, currency: "cad", status: "succeeded", legacy: false, kind: "money_only", ...over });

const snapshot = async (back = 0, now = NOW, place = studio) => {
  const read = await loadPracticeSnapshot(place, { role: "owner", studio_id: place.id }, back, now);
  if (!read) throw new Error("refused");
  const [today, week, month] = read.periods;
  const figures = (p: NonNullable<typeof today>) => ({ ...p, collected: p.collected === "currency_not_set" ? null : p.collected });
  return { today: figures(today!), week: figures(week!), month: figures(month!), view: practiceSnapshotView(read) };
};

beforeEach(() => {
  h.tables = {
    services: [{ id: "sv", studio_id: S, name: "Laser", price_cents: 10000 }, { id: "none", studio_id: S, name: "Talk", price_cents: null }, { id: "free", studio_id: S, name: "Consult", price_cents: 0 }],
    practitioners: [{ id: "p1", studio_id: S, display_name: "Ada", active: true }],
  };
  h.asked = [];
  h.money = { ok: true, jurisdiction: { country: "CA", currency: "cad" } };
});

describe("who can read it", () => {
  it.each([
    ["a practitioner", { role: "practitioner", studio_id: S }],
    ["an unknown role", { role: "OWNER", studio_id: S }],
    ["an owner of another studio", { role: "owner", studio_id: OTHER }],
  ])("%s gets nothing and no read is made", async (_who, viewer) => {
    visit("a", TODAY);
    expect(await loadPracticeSnapshot(studio, viewer, 0, NOW)).toBeNull();
    expect(h.asked).toEqual([]);
  });
  it("every read is limited to the owner's studio, and another studio's rows never count", async () => {
    visit("a", TODAY);
    settled("a", 10000);
    visit("x", TODAY, { studio_id: OTHER });
    settled("x", 99900, { studio_id: OTHER });
    const { today } = await snapshot();
    expect([today.booked?.cents, today.collected?.cents]).toEqual([10000, 10000]);
    expect(h.asked.length).toBeGreaterThan(5);
    expect(h.asked.filter((a) => a.studio !== S)).toEqual([]);
  });
});

describe("booked service value", () => {
  it("counts confirmed and completed visits, and leaves out cancellations and no-shows", async () => {
    visit("done", TODAY);
    visit("later", "2026-11-18T22:00:00Z", { status: "confirmed" });
    visit("friday", "2026-11-20T15:00:00Z", { status: "confirmed" });
    visit("month-end", "2026-11-30T15:00:00Z", { status: "confirmed" });
    visit("off", TODAY, { status: "cancelled" });
    visit("missed", TODAY, { status: "no_show" });
    const s = await snapshot();
    expect([s.today, s.week, s.month].map((p) => [p.booked?.visits, p.booked?.cents])).toEqual([[2, 20000], [3, 30000], [4, 40000]]);
  });
  it("a rescheduled visit counts once, on its new day", async () => {
    visit("moved", TODAY, { status: "confirmed" });
    h.tables.appointments![0]!.starts_at = "2026-11-10T15:00:00Z";
    const s = await snapshot();
    expect([s.today.booked?.cents, s.week.booked?.cents, s.month.booked?.cents]).toEqual([0, 0, 10000]);
  });
  it("a finished visit keeps the price agreed then, after the price list changes", async () => {
    visit("a", EARLIER);
    settled("a", 8000);
    h.tables.services![0]!.price_cents = 15000;
    const { month, view } = await snapshot();
    expect(month.booked).toEqual({ visits: 1, cents: 8000, withoutPrice: 0, finishedAtListPrice: 0 });
    expect(view.periods[2]!.booked).toEqual({ amount: "$80.00", notes: [] });
  });
  it("a finished visit with no written price uses the price list and says so", async () => {
    visit("a", EARLIER);
    card("a", 7000);
    const { month, view } = await snapshot();
    expect([month.booked?.cents, month.collected?.cents]).toEqual([10000, 7000]);
    expect(view.periods[2]!.booked.notes).toEqual(["1 finished visit at today's price"]);
  });
  it("uses the client's own price that is in force on the day of the visit", async () => {
    visit("early", "2026-11-16T15:00:00Z", { client_id: "c", status: "confirmed" });
    visit("late", "2026-11-17T15:00:00Z", { client_id: "c", status: "confirmed" });
    add("client_pricing", { studio_id: S, client_id: "c", service_name: "laser", price_cents: 7500, notes: null, effective_from: "2026-11-17" });
    expect((await snapshot()).week.booked?.cents).toBe(17500);
  });
  it("a visit without a clear price is counted and named, never added as zero", async () => {
    visit("none", TODAY, { service_id: "none", status: "confirmed" });
    expect((await snapshot()).view.periods[0]!.booked).toEqual({ amount: null, notes: ["No price"] });
    visit("free", TODAY, { service_id: "free", status: "confirmed" });
    visit("two", TODAY);
    settled("two", 8000);
    bill("two", 9000);
    const { today, view } = await snapshot();
    expect(today.booked).toEqual({ visits: 3, cents: 0, withoutPrice: 2, finishedAtListPrice: 0 });
    expect(view.periods[0]!.booked.notes).toEqual(["2 visits without a clear price, left out"]);
  });
  it("a price written in another currency is left out, never replaced by today's price list", async () => {
    visit("a", TODAY);
    settled("a", 8000, { currency: "usd" });
    const { today } = await snapshot();
    expect([today.booked?.cents, today.booked?.withoutPrice, today.collected]).toEqual([null, 1, { cents: 0, toCheck: 1 }]);
  });
});

describe("collected revenue", () => {
  it("adds cards, cash, e-transfer and other payments, and counts a partial payment as what was paid", async () => {
    visit("card", TODAY);
    card("card", 10000);
    visit("cash", TODAY);
    settled("cash", 9000);
    visit("transfer", TODAY);
    settled("transfer", 8000, { method: "paid_e_transfer" });
    visit("other", TODAY);
    settled("other", 7000, { method: "paid_other_external" });
    visit("part", TODAY);
    bill("part", 10000);
    external("part", "paid_cash", 2500);
    const { today } = await snapshot();
    expect([today.booked?.cents, today.collected?.cents]).toEqual([44000, 36500]);
  });
  it("a deposit and the rest of the bill are each counted once", async () => {
    visit("a", TODAY);
    bill("a", 10000);
    external("a", "paid_e_transfer", 3000);
    card("a", 7000, { visit_bill_id: "b" });
    const { today } = await snapshot();
    expect([today.booked?.cents, today.collected]).toEqual([10000, { cents: 10000, toCheck: 0 }]);
  });
  it("takes full and part refunds off once, on the day of the visit, and says how much", async () => {
    visit("full", TODAY);
    card("full", 2200, { refund_status: "succeeded", refund_amount_cents: 2200, stripe_refund_status: "succeeded", stripe_refund_id: "re", stripe_charge_refund_event_id: "evt" });
    visit("part", TODAY);
    bill("part", 13000);
    external("part", "paid_cash", 13000);
    refund("part", 2500, { external_payment_id: "ex-part-paid_cash" });
    const { today, view } = await snapshot();
    expect(today.collected).toEqual({ cents: 10500, toCheck: 0, refunds: { paid: 15200, returned: 4700 } });
    expect(view.periods[0]!.collected).toEqual({ amount: "$105.00", notes: ["Refunds $47.00, taken off"] });
  });
  it("a waived visit keeps its booked value and collects nothing", async () => {
    visit("a", TODAY);
    settled("a", null, { method: "waived", quoted_amount_cents: 9000 });
    const { today } = await snapshot();
    expect([today.booked?.cents, today.collected?.cents]).toEqual([9000, 0]);
  });
  it("a no-show fee is money collected, not booked value", async () => {
    visit("missed", TODAY, { status: "no_show" });
    card("missed", 4000, { charge_reason: "no_show_fee" });
    const { today } = await snapshot();
    expect([today.booked?.cents, today.collected?.cents]).toEqual([0, 4000]);
  });
  it("includes sales tax in what was paid, as the Statement does", async () => {
    visit("a", TODAY);
    settled("a", 11300, { quoted_amount_cents: 10000 });
    const { today } = await snapshot();
    expect([today.booked?.cents, today.collected?.cents]).toEqual([10000, 11300]);
  });
  it("leaves out test cards, failed cards and money still owed", async () => {
    visit("a", TODAY);
    card("a", 5000, { stripe_livemode: false });
    visit("b", TODAY);
    card("b", 5000, { status: "failed" });
    visit("c", TODAY);
    settled("c", null, { method: "still_owes", quoted_amount_cents: 10000 });
    expect((await snapshot()).today.collected?.cents).toBe(0);
  });
  it("a payment in another currency is left out and named", async () => {
    visit("a", TODAY);
    settled("a", 5000);
    settled("a", 3000, { currency: "usd", quoted_amount_cents: null });
    expect((await snapshot()).view.periods[0]!.collected).toEqual({ amount: "$50.00", notes: ["1 payment or refund to check, left out"] });
  });
});

describe("periods", () => {
  it("use the studio's own midnight", async () => {
    visit("in", "2026-11-18T05:00:00Z");
    visit("before", "2026-11-18T04:59:59Z");
    visit("last", "2026-11-19T04:59:59Z");
    visit("after", "2026-11-19T05:00:00Z");
    visit("west", "2026-11-19T07:59:59Z");
    const toronto = await snapshot();
    expect([toronto.today.booked?.visits, toronto.week.booked?.visits]).toEqual([2, 5]);
    expect((await snapshot(0, NOW, { id: S, timezone: "America/Los_Angeles" })).today.booked?.visits).toBe(3);
  });
  it("keep their edges when the clocks change", async () => {
    visit("sat", "2027-03-14T04:59:59Z");
    visit("sun", "2027-03-14T05:00:00Z");
    visit("end", "2027-03-21T03:59:59Z");
    visit("over", "2027-03-21T04:00:00Z");
    expect((await snapshot(0, new Date("2027-03-17T15:00:00Z"))).week.booked?.visits).toBe(2);
  });
  it("go back by one day, one week and one month, over a New Year", async () => {
    visit("day", "2026-12-31T15:00:00Z");
    visit("week", "2026-12-21T15:00:00Z");
    visit("month", "2026-12-02T15:00:00Z");
    const s = await snapshot(1, new Date("2027-01-01T15:00:00Z"));
    expect([s.today, s.week, s.month].map((p) => [p.label, p.dates, p.booked?.visits])).toEqual([
      ["Yesterday", "Thu, Dec 31, 2026", 1], ["Last week", "Dec 20 to Dec 26, 2026", 1], ["Last month", "December 2026", 3],
    ]);
  });
  it("read a visit that is in all three only once", async () => {
    visit("a", TODAY);
    await snapshot();
    expect(h.asked.filter((a) => a.table === "appointments")).toHaveLength(1);
  });
  it("an empty period is a true zero", async () => {
    expect((await snapshot()).view.periods.map((p) => [p.booked.amount, p.collected.amount])).toEqual([["$0.00", "$0.00"], ["$0.00", "$0.00"], ["$0.00", "$0.00"]]);
  });
});

describe("what could not be read is never a zero", () => {
  const amounts = async (back = 0) => (await snapshot(back)).view.periods.map((p) => [p.booked, p.collected]);
  const unread = { amount: null, notes: ["Could not be read"] };
  it("no appointments: none of the six", async () => {
    h.tables.appointments = null;
    expect(await amounts()).toEqual([[unread, unread], [unread, unread], [unread, unread]]);
  });
  it.each(["payment_charge_attempts", "appointment_settlements", "visit_bills", "payment_refunds"])("no %s: nothing collected is claimed, and no price for finished visits", async (table) => {
    visit("a", TODAY);
    h.tables[table] = null;
    expect((await amounts())[0]).toEqual([unread, unread]);
  });
  it.each(["services", "client_pricing"])("no %s: the collected figures stay", async (table) => {
    visit("a", TODAY, { status: "confirmed" });
    visit("b", MONDAY);
    settled("b", 9000);
    h.tables[table] = null;
    const { view } = await snapshot();
    expect(view.periods.slice(0, 2).map((p) => [p.booked, p.collected.amount])).toEqual([[unread, "$0.00"], [unread, "$90.00"]]);
  });
  it("one window that fails leaves the others", async () => {
    visit("good", "2026-10-07T15:00:00Z");
    visit("bad", "2026-11-17T15:00:00Z", { client_id: null });
    const [yesterday, lastWeek, lastMonth] = await amounts(1);
    expect([yesterday, lastWeek![0]!.amount, lastMonth![0]!.amount]).toEqual([[unread, unread], "$0.00", "$100.00"]);
  });
  it("a currency that is not set, or not read, says which", async () => {
    visit("a", TODAY, { status: "confirmed" });
    h.money = { ok: false, reason: "missing" };
    expect((await amounts())[0]).toEqual([{ amount: "$100.00", notes: [] }, { amount: null, notes: ["Payment currency not set"] }]);
    h.money = { ok: false, reason: "read_failed" };
    expect((await amounts())[0]).toEqual([unread, unread]);
  });
});

describe("reconciles with the reports that are already there", () => {
  const busy = () => {
    visit("a", TODAY);
    card("a", 10000);
    visit("b", MONDAY);
    settled("b", 9000);
    visit("c", "2026-11-17T15:00:00Z");
    bill("c", 12000);
    external("c", "paid_cash", 12000);
    refund("c", 3000, { external_payment_id: "ex-c-paid_cash" });
    visit("d", EARLIER);
    settled("d", 6000, { method: "paid_e_transfer" });
    visit("e", "2026-11-20T15:00:00Z", { status: "confirmed" });
    visit("f", MONDAY, { status: "no_show" });
    card("f", 4000, { charge_reason: "no_show_fee" });
  };
  it("collected this week equals the Business overview's own collected figure", async () => {
    busy();
    const { week } = await snapshot();
    expect(week.collected).toEqual({ cents: 32000, toCheck: 0, refunds: { paid: 35000, returned: 3000 } });
    expect(week.collected).toEqual((await loadWeekSoFar(studio, "cad", { viewerIsOwner: true }, NOW)).collected);
  });
  it("booked this week, before any visit, equals Projected revenue for the same days", async () => {
    const sunday = new Date("2026-11-15T05:00:00Z");
    visit("a", MONDAY, { status: "confirmed", client_id: "c" });
    visit("b", TODAY, { status: "confirmed" });
    visit("c", TODAY, { status: "confirmed", service_id: "none" });
    add("client_pricing", { studio_id: S, client_id: "c", service_name: "Laser", price_cents: 7500, notes: null, effective_from: "2026-01-01" });
    const ahead = await loadBookedAhead(studio, "this", { viewerIsOwner: true }, sunday);
    if (!ahead.ok) throw new Error("not read");
    const { booked } = (await snapshot(0, sunday)).week;
    expect([booked?.visits, booked?.cents, booked?.withoutPrice]).toEqual([ahead.ahead.visits, ahead.ahead.cents, ahead.ahead.withoutPrice]);
    expect(booked?.cents).toBe(17500);
  });
  it("collected last month equals Analytics, apart from the part refund that Analytics lists beside its figure", async () => {
    busy();
    const december = new Date("2026-12-10T15:00:00Z");
    const read = await loadOverview({ role: "owner" }, studio, "cad", { period: "previous_month" }, { strict: false, appointmentReads: "separate" }, december, db);
    if (read.access !== "granted" || !read.ok || !read.view.collected.available) throw new Error("not read");
    const { collected } = (await snapshot(1, december)).month;
    expect([collected?.cents, read.view.collected.value.headlineCents]).toEqual([38000, 41000]);
    expect(read.view.collected.value.headlineCents - collected!.cents).toBe(collected!.refunds!.returned);
  });
});

describe("the Statement and the Practice Snapshot agree: gross collected less refunds is net collected", () => {
  const LAST_MONTH = "2026-10-14T15:00:00Z";
  const fullyRefunded = (cents: number) => ({ refund_status: "succeeded", refund_amount_cents: cents, stripe_refund_status: "succeeded", stripe_refund_id: "re", stripe_charge_refund_event_id: "evt" });
  const statement = async (month: "2026-10" | "2026-11") => {
    const view = await loadStatementView({ role: "owner" }, studio, month, "cad", db);
    if (view.access !== "granted" || !view.ok) throw new Error("no statement");
    const html = renderToStaticMarkup(createElement(StatementView as never, { view, currency: "cad", format: (c: number) => formatStatementMoney(c, "cad"), maxMonth: "2026-11", page: 1, studioName: "Studio One" }));
    const from = html.indexOf('aria-label="Summary"');
    const { collectedCents: gross, refundedCents: refunds, netCents: net } = bucketMoneySummary(view.statement.all);
    return { money: { gross, refunds, net }, methods: bucketMethodBreakdown(view.statement.all), card: html.slice(from, html.indexOf("</section>", from)).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"), html };
  };
  const cases: [string, () => void, { gross: number; refunds: number; net: number }][] = [
    ["a full refund", () => card("v", 10000, fullyRefunded(10000)), { gross: 10000, refunds: 10000, net: 0 }],
    ["a partial refund", () => { bill("v", 10000); external("v", "paid_cash", 10000); refund("v", 2500, { external_payment_id: "ex-v-paid_cash" }); }, { gross: 10000, refunds: 2500, net: 7500 }],
    ["a waived visit", () => settled("v", 9000, { method: "waived", quoted_amount_cents: 9000 }), { gross: 0, refunds: 0, net: 0 }],
    ["sales tax in the payment", () => settled("v", 11300, { quoted_amount_cents: 10000 }), { gross: 11300, refunds: 0, net: 11300 }],
    ["sales tax, all of it refunded", () => card("v", 11300, fullyRefunded(11300)), { gross: 11300, refunds: 11300, net: 0 }],
    ["a no-show fee", () => card("v", 4000, { charge_reason: "no_show_fee" }), { gross: 4000, refunds: 0, net: 4000 }],
    ["a late-cancellation fee, refunded in full", () => card("v", 4000, { charge_reason: "late_cancellation_fee", ...fullyRefunded(4000) }), { gross: 4000, refunds: 4000, net: 0 }],
  ];
  const starts = (name: string, at: string) => visit("v", at, name.includes("no-show") ? { status: "no_show" } : name.includes("cancellation") ? { status: "cancelled" } : {});

  it.each(cases)("%s, this month", async (name, pay, money) => {
    starts(name, TODAY);
    pay();
    const [st, snap] = [await statement("2026-11"), await snapshot()];
    expect(st.money).toEqual(money);
    expect([snap.today, snap.week, snap.month].map((p) => p.collected?.cents)).toEqual([money.net, money.net, money.net]);
  });
  it.each(cases)("%s, last month", async (name, pay, money) => {
    starts(name, LAST_MONTH);
    pay();
    expect((await statement("2026-10")).money).toEqual(money);
    expect((await snapshot(1)).month.collected?.cents).toBe(money.net);
    expect((await statement("2026-11")).money).toEqual({ gross: 0, refunds: 0, net: 0 });
    expect((await snapshot()).month.collected?.cents).toBe(0);
  });
  it("everything together: each period has its own money, and the Statement prints the three figures", async () => {
    visit("full", TODAY);
    card("full", 2200, fullyRefunded(2200));
    visit("part", MONDAY);
    bill("part", 13000);
    external("part", "paid_cash", 13000);
    refund("part", 2500, { external_payment_id: "ex-part-paid_cash" });
    visit("waived", MONDAY);
    settled("waived", 9000, { method: "waived", quoted_amount_cents: 9000 });
    visit("missed", EARLIER, { status: "no_show" });
    card("missed", 4000, { charge_reason: "no_show_fee" });
    visit("october", LAST_MONTH);
    settled("october", 11300, { quoted_amount_cents: 10000 });

    const snap = await snapshot();
    expect([snap.today, snap.week, snap.month].map((p) => p.collected?.cents)).toEqual([0, 10500, 14500]);
    const november = await statement("2026-11");
    expect(november.money).toEqual({ gross: 19200, refunds: 4700, net: 14500 });
    expect((await statement("2026-10")).money).toEqual({ gross: 11300, refunds: 0, net: 11300 });
    expect((await snapshot(1)).month.collected?.cents).toBe(11300);

    expect(november.methods!.map((m) => [m.kind, m.cents])).toEqual([["collected_card_session", 2200], ["collected_card_fee", 4000], ["collected_cash", 13000]]);
    expect(november.card).toContain("Gross collected|$192.00");
    expect(november.card).toContain("Refunds|$47.00|Net collected|$145.00|");
    expect(november.html).toContain("Gross collected $192.00 CAD · Refunds $47.00 CAD · Net collected $145.00 CAD");
  });
  it("a payment that is still to be checked is said on both screens, in the same words", async () => {
    visit("v", TODAY);
    card("v", 12000, { refund_status: "pending", refund_amount_cents: 3000, stripe_refund_status: "pending", stripe_refund_id: "re" });
    const words = "1 payment or refund to check, left out";
    expect((await snapshot()).view.periods[2]!.collected.notes).toEqual([words]);
    expect((await statement("2026-11")).card).toContain(words);
    expect((await statement("2026-10")).card).not.toContain("to check");
  });
  it("a refund still waiting at Stripe is said, and its payment stays in the figures", async () => {
    visit("v", TODAY);
    bill("v", 12000);
    card("v", 12000, { id: "split", visit_bill_id: "bill-v" });
    refund("v", 3000, { attempt_id: "split", status: "pending_stripe" });
    const november = await statement("2026-11");
    expect(november.money).toEqual({ gross: 12000, refunds: 0, net: 12000 });
    expect(november.card).toContain("1 payment or refund to check, left out");
    expect((await snapshot()).view.periods[2]!.collected).toEqual({ amount: "$120.00", notes: ["1 payment or refund to check, left out"] });
  });
  it("a month with only a full refund is not called a month with no money", async () => {
    visit("v", TODAY);
    card("v", 10000, fullyRefunded(10000));
    const { card: summary } = await statement("2026-11");
    expect(summary).toContain("Gross collected|$100.00");
    expect(summary).not.toContain("No recorded money");
  });
});

describe("the name of a period", () => {
  it.each([
    [0, ["Today", "This week", "This month"]],
    [1, ["Yesterday", "Last week", "Last month"]],
    [2, ["2 days ago", "2 weeks ago", "2 months ago"]],
    [3, ["3 days ago", "3 weeks ago", "3 months ago"]],
  ])("%i back", async (back, labels) => {
    expect((await snapshot(back)).view.periods.map((p) => p.label)).toEqual(labels);
  });
});
