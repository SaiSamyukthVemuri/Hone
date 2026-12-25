import { describe, expect, it, vi } from "vitest";
import { amountOf, movementOf, recurringOf, revenueOf, standingAt, type Book, type BookStudio, type MoneyEntry, type SubscriptionChange } from "@/lib/admin/business/definitions";
import { readFilters } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";
import { findStudioRevenue, knownAmount, readStudioRevenueQuery, revenueByStudio } from "@/lib/admin/business/studio-revenue";
import { readSubscriptionQuery, subscriptionList } from "@/lib/admin/business/subscription-list";
import { directoryQuery, findStudios, planGroup } from "@/lib/admin/studio-directory";
import { sampleStudioRecords } from "@/lib/admin/studio-sample";

vi.mock("server-only", () => ({}));
const filters = readFilters({}, new Date(SAMPLE_NOW));
const studio = (id: string, over: Partial<BookStudio> = {}): BookStudio => ({ id, name: id, access: "subscription", grandfathered: false, trialUntil: null, country: null, region: null, createdAt: "2026-09-01T00:00:00Z", renewsAt: null, subscription: null, lastActivityAt: null, ...over });
const entry = (studioId: string | null, over: Partial<MoneyEntry> = {}): MoneyEntry => ({ id: studioId + JSON.stringify(over), kind: "payment", source: "subscription", studioId, at: "2026-12-10T15:00:00Z", currency: "USD", totalCents: 5000, taxCents: 100, taxes: [], taxOff: false, record: "r", settled: true, ...over });
const change = (studioId: string, over: Partial<SubscriptionChange> = {}): SubscriptionChange => ({ studioId, at: "2026-10-01T15:00:00Z", state: "active", plan: "solo", monthlyCents: 4900, currency: "USD", endsAt: null, ...over });
const book = (over: Partial<Book>): Book => ({ now: SAMPLE_NOW, mode: "test", entries: [], changes: [], studios: [], people: [], costs: [], compared: { state: "ok", at: SAMPLE_NOW, coversFrom: null }, unread: [], ...over });
const names = (b: Book, params: Record<string, string>) => findStudioRevenue(revenueByStudio(b, filters), readStudioRevenueQuery(params)).shown.map((r) => r.name);

describe("revenue by studio", () => {
  it("adds up to the figures of the page, in each currency alone", () => {
    const { book: sample } = buildSample();
    const rows = revenueByStudio(sample, filters);
    const add = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((sum, r) => sum + pick(r), 0);
    const page = revenueOf(sample, filters.period, "USD");
    expect([add((r) => r.period.subscription), add((r) => r.period.fees), add((r) => r.period.total)]).toEqual([page.subscription.net, page.fees.net, page.total.net].map(amountOf));
    const two = book({ studios: [studio("a")], entries: [entry("a"), entry("a", { currency: "CAD", totalCents: 9000 })] });
    expect(revenueByStudio(two, filters).map((r) => [r.currency, r.lifetime.total])).toEqual([["USD", 4900]]);
    expect(revenueByStudio(two, { ...filters, currency: "CAD" }).map((r) => [r.currency, r.lifetime.total])).toEqual([["CAD", 8900]]);
  });
  it("tells the period from the lifetime, and names the first payment, the last one and the time between", () => {
    const b = book({ studios: [studio("a"), studio("gone")], changes: [change("a"), change("gone", { state: "ended", at: "2026-11-10T15:00:00Z" })],
      entries: [entry("a", { at: "2026-10-01T15:00:00Z" }), entry("a"), entry("a", { kind: "refund", totalCents: 1000, taxCents: 0, at: "2026-12-20T15:00:00Z" }), entry("a", { source: "platform_fee", totalCents: 50, taxCents: 0, at: "2026-12-21T15:00:00Z" }), entry("gone", { at: "2026-10-11T15:00:00Z" })] });
    const [a, gone] = revenueByStudio(b, filters);
    expect(a).toMatchObject({ period: { subscription: 3900, fees: 50, total: 3950 }, lifetime: { total: 8850 }, firstPaidAt: "2026-10-01T15:00:00Z", lastPaidAt: "2026-12-10T15:00:00Z", tenureDays: 84, history: "complete" });
    expect(gone).toMatchObject({ period: { total: 0 }, tenureDays: 30 });
  });
  it("never reads an incomplete history as zero", () => {
    const pays = { studios: [studio("a")], changes: [change("a")] };
    const [missing] = revenueByStudio(book(pays), filters);
    expect([missing!.history, knownAmount(missing!, 0)]).toEqual(["partial", null]);
    const [never] = revenueByStudio(book({ ...pays, compared: { state: "never", at: null, coversFrom: null } }), filters);
    expect(never!.history).toBe("unknown");
    const [failed] = revenueByStudio(book({ ...pays, entries: [entry("a")], compared: { state: "failed", at: SAMPLE_NOW, coversFrom: null } }), filters);
    expect([failed!.history, knownAmount(failed!, 4900)]).toEqual(["partial", 4900]);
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

describe("one definition on every page", () => {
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
