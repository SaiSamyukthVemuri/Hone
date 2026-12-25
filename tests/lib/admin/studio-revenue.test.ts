import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RevenueView } from "@/app/admin/revenue/revenue-view";
import { amountOf, movementOf, recurringOf, revenueOf, standingAt, taxOf, type Book, type BookStudio, type Figure, type MoneyEntry, type SubscriptionChange } from "@/lib/admin/business/definitions";
import { readFilters } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";
import { findStudioRevenue, knownAmount, readStudioRevenueQuery, revenueByStudio } from "@/lib/admin/business/studio-revenue";
import { readSubscriptionQuery, studioWord, subscriptionList } from "@/lib/admin/business/subscription-list";
import { readTransactionQuery } from "@/lib/admin/business/transactions";
import { directoryQuery, findStudios, planGroup } from "@/lib/admin/studio-directory";
import { sampleStudioRecords } from "@/lib/admin/studio-sample";

vi.mock("server-only", () => ({}));
const filters = readFilters({}, new Date(SAMPLE_NOW));
const studio = (id: string, over: Partial<BookStudio> = {}): BookStudio => ({ id, name: id, access: "subscription", grandfathered: false, trialUntil: null, country: null, region: null, createdAt: "2026-09-01T00:00:00Z", renewsAt: null, subscription: null, lastActivityAt: null, ...over });
const entry = (studioId: string | null, over: Partial<MoneyEntry> = {}): MoneyEntry => ({ id: studioId + JSON.stringify(over), kind: "payment", source: "subscription", studioId, at: "2026-12-10T15:00:00Z", currency: "USD", totalCents: 5000, taxCents: 100, taxes: [], taxOff: false, record: "r", settled: true, ...over });
const change = (studioId: string, over: Partial<SubscriptionChange> = {}): SubscriptionChange => ({ studioId, at: "2026-10-01T15:00:00Z", state: "active", plan: "solo", monthlyCents: 4900, currency: "USD", endsAt: null, ...over });
const book = (over: Partial<Book>): Book => ({ now: SAMPLE_NOW, mode: "test", entries: [], changes: [], studios: [], people: [], costs: [], compared: { state: "ok", at: SAMPLE_NOW, coversFrom: null }, unread: [], ...over });
const names = (b: Book, params: Record<string, string>) => findStudioRevenue(revenueByStudio(b, filters), readStudioRevenueQuery(params)).shown.map((r) => r.name);
const view = (b: Book, f = filters) => renderToStaticMarkup(createElement(RevenueView, { book: b, sampleGap: null, filters: f, view: "period", query: readTransactionQuery({}), studioQuery: readStudioRevenueQuery({}), controls: null, compare: null, loadSample: null, exempt: null, volume: null }));

describe("revenue by studio", () => {
  it("adds up to the figures of the page, in each currency alone", () => {
    const { book: sample } = buildSample();
    const rows = revenueByStudio(sample, filters);
    const add = (pick: (r: (typeof rows)[number]) => Figure) => rows.reduce((sum, r) => sum + (amountOf(pick(r)) ?? 0), 0);
    const page = revenueOf(sample, filters.period, "USD");
    expect([add((r) => r.period.subscription), add((r) => r.period.fees), add((r) => r.period.total)]).toEqual([page.subscription.net, page.fees.net, page.total.net].map(amountOf));
    const two = book({ studios: [studio("a")], entries: [entry("a"), entry("a", { currency: "CAD", totalCents: 9000 })] });
    expect(revenueByStudio(two, filters).map((r) => [r.currency, amountOf(r.lifetime.total)])).toEqual([["USD", 4900]]);
    expect(revenueByStudio(two, { ...filters, currency: "CAD" }).map((r) => [r.currency, amountOf(r.lifetime.total)])).toEqual([["CAD", 8900]]);
  });
  it("tells the period from the lifetime, and names the first payment, the last one and the time between", () => {
    const b = book({ studios: [studio("a"), studio("gone")], changes: [change("a"), change("gone", { state: "ended", at: "2026-11-10T15:00:00Z" })],
      entries: [entry("a", { at: "2026-10-01T15:00:00Z" }), entry("a"), entry("a", { kind: "refund", totalCents: 1000, taxCents: 0, at: "2026-12-20T15:00:00Z" }), entry("a", { source: "platform_fee", totalCents: 50, taxCents: 0, at: "2026-12-21T15:00:00Z" }), entry("gone", { at: "2026-10-11T15:00:00Z" })] });
    const [a, gone] = revenueByStudio(b, filters);
    expect(a).toMatchObject({ period: { subscription: { amount: 3900 }, fees: { amount: 50 }, total: { amount: 3950 } }, lifetime: { total: { amount: 8850 } }, firstPaidAt: "2026-10-01T15:00:00Z", lastPaidAt: "2026-12-10T15:00:00Z", tenureDays: 84, history: "complete" });
    expect(gone).toMatchObject({ period: { total: { amount: 0 } }, tenureDays: 30 });
  });
  it("never reads an incomplete history as zero", () => {
    const pays = { studios: [studio("a")], changes: [change("a")] };
    const [missing] = revenueByStudio(book(pays), filters);
    expect([missing!.history, knownAmount(missing!, missing!.lifetime.total)]).toEqual(["partial", null]);
    const [never] = revenueByStudio(book({ ...pays, compared: { state: "never", at: null, coversFrom: null } }), filters);
    expect(never!.history).toBe("unknown");
    const [failed] = revenueByStudio(book({ ...pays, entries: [entry("a")], compared: { state: "failed", at: SAMPLE_NOW, coversFrom: null } }), filters);
    expect([failed!.history, knownAmount(failed!, failed!.lifetime.total)]).toEqual(["partial", 4900]);
    const [known] = revenueByStudio(book({ ...pays, entries: [entry("a", { at: "2026-10-01T15:00:00Z" })] }), filters);
    expect([known!.history, knownAmount(known!, known!.period.total)]).toEqual(["complete", 0]);
  });
  it("sorts the whole list before it cuts it, both ways, and unknown stands last both times", () => {
    const b = book({ studios: ["a", "b", "c", "d"].map((id) => studio(id)), changes: [change("d")], entries: [entry("a", { totalCents: 200 }), entry("b", { totalCents: 300 }), entry("c", { totalCents: 900 })] });
    expect(names(b, {})).toEqual(["c", "b", "a", "d"]);
    expect(names(b, { sort: "total-asc" })).toEqual(["a", "b", "c", "d"]);
    expect(names(b, { sort: "name-desc" })).toEqual(["d", "c", "b", "a"]);
    expect(names(b, { studio: "B" })).toEqual(["b"]);
    const many = book({ studios: Array.from({ length: 40 }, (_, i) => studio("s" + i)), entries: Array.from({ length: 40 }, (_, i) => entry("s" + i, { totalCents: 200 + i })) });
    const list = findStudioRevenue(revenueByStudio(many, filters), readStudioRevenueQuery({}));
    expect([list.shown.length, list.shown[0]!.name, list.found, list.more]).toEqual([10, "s39", 40, 25]);
    expect(findStudioRevenue(revenueByStudio(many, filters), readStudioRevenueQuery({ rows: "35" }))).toMatchObject({ found: 40, more: 5 });
  });
  it("refuses a sort or a number of rows nobody knows", () => {
    expect(readStudioRevenueQuery({ sort: "toString-asc", rows: "-4" })).toEqual({ studio: "", by: "total-desc", rows: 10 });
    expect(readStudioRevenueQuery({ rows: "1e9" }).rows).toBe(10);
  });
});

describe("what is known, and in which currency", () => {
  const cad = { ...filters, currency: "CAD" };
  it("a plan in another currency leaves this list complete", () => {
    const b = book({ studios: [studio("a")], changes: [change("a")], entries: [entry("a", { at: "2026-10-01T15:00:00Z" }), entry("a", { source: "platform_fee", currency: "CAD", totalCents: 50, taxCents: 0 })] });
    const [row] = revenueByStudio(b, cad);
    expect(row!.history).toBe("complete");
    expect(row).toMatchObject({ firstPaidAt: "2026-10-01T15:00:00Z", lastPaidAt: "2026-10-01T15:00:00Z", tenureDays: 84, plan: { currency: "USD", ended: false } });
    expect(knownAmount(row!, row!.lifetime.subscription)).toBe(0);
    expect(revenueByStudio(b, filters)[0]).toMatchObject({ history: "complete", plan: null });
    expect(view(b, cad)).toContain("Pays its plan in USD");
    expect(view(b, cad)).not.toContain(">Incomplete history</span>");
  });
  it("an unknown amount stands last both ways, and never shows as zero", () => {
    const b = book({ studios: ["a", "b", "c"].map((id) => studio(id)), entries: [entry("a", { totalCents: 4900, taxCents: null }), entry("b", { totalCents: 300 }), entry("c", { totalCents: 900 })] });
    for (const key of ["total", "lifetime", "subscription"]) expect([names(b, { sort: key + "-asc" }), names(b, { sort: key + "-desc" })], key).toEqual([["b", "c", "a"], ["c", "b", "a"]]);
    const own = revenueByStudio(book({ studios: [studio("a")], entries: [entry("a", { totalCents: 4900, taxCents: null }), entry("a", { source: "platform_fee", totalCents: 50, taxCents: 0 })] }), filters)[0]!;
    expect(own.period).toEqual({ subscription: { state: "unknown", missing: 1 }, fees: { state: "value", amount: 50 }, total: { state: "incomplete", amount: 50, missing: 1 } });
  });
  it("marks the figure itself when a part of it is unknown", () => {
    const page = view(book({ studios: [studio("a")], entries: [entry("a", { at: "2026-10-01T15:00:00Z" }), entry("a", { totalCents: 4900, taxCents: null })] }));
    expect(page.match(/\$49\.00<span[^>]*>Not complete/g)).toHaveLength(2);
    expect(page).toMatch(/>Unknown<\/td><td[^>]*>\$0\.00<\/td><td[^>]*>Unknown<\/td><td[^>]*>\$49\.00</);
  });
});

describe("the same rule in every other sum", () => {
  const only = book({ studios: [studio("a")], changes: [change("a", { monthlyCents: null })], entries: [entry("a", { taxCents: null })] });
  it("a total with nothing known behind it is unknown", () => {
    const { total } = revenueOf(only, filters.period, "USD");
    expect([total.net, total.collected]).toEqual([{ state: "unknown", missing: 1 }, { state: "unknown", missing: 1 }]);
    expect(taxOf(only, filters.period, "USD").net).toEqual({ state: "unknown", missing: 1 });
    expect(recurringOf(only, standingAt(only, Date.parse(SAMPLE_NOW)), "USD").figure).toEqual({ state: "unknown", missing: 1 });
    expect(revenueOf(book({ entries: [entry("a", { source: "platform_fee", taxCents: 0, settled: false })] }), filters.period, "USD").total).toMatchObject({ net: { state: "incomplete", amount: 5000 }, returned: { state: "unknown" } });
  });
  it("no record at all is still zero", () => expect(revenueOf(book({}), filters.period, "USD").total.net).toEqual({ state: "value", amount: 0 }));
  it("money of unknown size in another currency is still named", () => {
    expect(view(book({ studios: [studio("a")], entries: [entry("a"), entry("a", { currency: "CAD", taxCents: null })] }))).toContain("in CAD in this period, but how much is not known");
  });
});

describe("one definition on every page", () => {
  it("a studio that is removed or Hone's own today is still in the list of the past figure", () => {
    const b = book({ studios: [studio("own", { access: "internal" })], changes: [change("own"), change("gone"), change("left"), change("left", { state: "ended", at: "2026-12-05T15:00:00Z" })] });
    const then = standingAt(b, Date.parse(SAMPLE_NOW));
    const lost = movementOf(b, filters.period).lost;
    const shown = (show: string) => subscriptionList(b, then, readSubscriptionQuery({ show }), lost).rows.map((r) => [r.studio.name, studioWord(r)]);
    expect(recurringOf(b, then, "USD").paying).toBe(2);
    expect(shown("paying")).toEqual([["own", "Hone's own today"], ["Removed studio", "No longer in Hone"]]);
    expect(shown("left")).toEqual([["Removed studio", "No longer in Hone"]]);
  });
  const sample = buildSample();
  const at = standingAt(sample.book, Date.parse(SAMPLE_NOW));
  const move = movementOf(sample.book, filters.period);
  const list = (show: string) => subscriptionList(sample.book, at, readSubscriptionQuery({ show }), move.lost).rows;
  it("a figure opens a list of exactly the studios it counts", () => {
    const { paying, renewing, ending } = recurringOf(sample.book, at, "USD");
    expect([list("paying"), list("renewing"), list("ending"), list("left")].map((rows) => rows.length)).toEqual([paying, renewing, ending, move.lost.length]);
  });
  it("the directory counts the same studios as paying, and a failed payment is past due", () => {
    const records = sampleStudioRecords(sample);
    const of = (group: string) => records.filter((s) => planGroup(s) === group).map((s) => s.id).sort();
    expect(of("paid")).toEqual(list("paying").map((r) => r.studio.id).sort());
    expect(of("free")).toEqual(list("free").map((r) => r.studio.id).sort());
    expect(of("past_due")).toEqual(list("past_due").map((r) => r.studio.id).sort());
    expect(findStudios(records, directoryQuery({ plan: "past_due" })).total).toBe(2);
  });
});
