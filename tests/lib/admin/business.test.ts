import { describe, expect, it } from "vitest";
import { amountOf, eligibleOf, movementOf, recurringOf, revenueOf, runningRevenue, standingAt, studiosAt, subscriptionRows, taxOf, taxOffInvoices, usersOf, type Book, type MoneyEntry, type SubscriptionChange } from "@/lib/admin/business/definitions";
import { moneyText } from "@/lib/admin/business/format";
import { bucketsOf, endOfDay, longRange, periodOf, readFilters, shiftMonths, startOfDay } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW, sampleFromRows, sampleRows } from "@/lib/admin/business/sample";

const now = new Date(SAMPLE_NOW);
const december = readFilters({}, now).period;
const sample = buildSample();
const { book, receipts, invitations } = sample;
const at = standingAt(book, endOfDay(december.to));
const rows = subscriptionRows(book, at);

describe("the sample adds up to the approved design", () => {
  it("revenue, by source and by six days", () => {
    const r = revenueOf(book, december, "USD");
    expect([r.total.net, r.subscription.net, r.fees.net].map(amountOf)).toEqual([508000, 432000, 76000]);
    expect([r.total.collected, r.subscription.collected, r.fees.collected].map(amountOf)).toEqual([518000, 440000, 78000]);
    expect([r.total.returned, r.subscription.returned, r.fees.returned].map(amountOf)).toEqual([-10000, -8000, -2000]);
    const blocks = bucketsOf(december, "period");
    expect(blocks.map((b) => b.label)).toEqual(["Dec 1–6", "7–12", "13–18", "19–24"]);
    expect(blocks.map((b) => amountOf(revenueOf(book, b, "USD").total.net))).toEqual([94000, 122000, 137000, 155000]);
    expect(blocks.map((b) => amountOf(revenueOf(book, b, "USD").fees.net))).toEqual([10100, 18300, 21600, 26000]);
    expect(amountOf(revenueOf(book, december.before, "USD").total.net)).toBe(453600);
    expect(runningRevenue(book, december, "USD").at(-1)).toBe(508000);
  });
  it("recurring, movement and groups", () => {
    const m = recurringOf(book, at, "USD");
    expect([m.figure, m.paying, m.renewing, m.ending]).toEqual([{ state: "value", amount: 440000 }, 62, 58, 4]);
    expect(m.rates.map((r) => [r.count, r.monthlyCents])).toEqual([[33, 9900], [23, 4900], [6, 100]]);
    const move = movementOf(book, december);
    expect([move.opening, move.joined.length, move.returned.length, move.lost.length, move.unpaid.length, move.closing]).toEqual([60, 4, 0, 2, 0, 62]);
    expect(move.churn!.toFixed(1)).toBe("3.3");
    const count = (g: string) => rows.filter((r) => r.groups.includes(g as never)).length;
    expect(["past_due", "paused", "free", "internal"].map(count)).toEqual([2, 3, 17, 1]);
    expect(eligibleOf(rows)).toHaveLength(84);
    expect(rows.filter((r) => r.groups.includes("past_due")).reduce((t, r) => t + r.change!.monthlyCents!, 0)).toBe(14800);
  });
  it("tax by place, and the invoices without tax", () => {
    const t = taxOf(book, december, "USD");
    expect([t.collected, t.refunded, t.net].map(amountOf)).toEqual([41200, 2600, 38600]);
    expect(t.places.map((p) => [p.place, p.net])).toEqual([["Region A", 19700], ["Region B", 11200], ["Region C", 7700]]);
    expect(t.unplaced).toBe(0);
    expect(taxOffInvoices(book)).toHaveLength(5);
  });
  it("users, receipts and invitations", () => {
    const users = usersOf(book, studiosAt(book, endOfDay(december.to)))!;
    expect([users.total, users.active]).toEqual([244, 200]);
    expect(users.roles).toEqual({ owner: 83, practitioner: 108, receptionist: 53 });
    expect([receipts.length, new Set(receipts.map((r) => r.studioId)).size, receipts.flatMap((r) => r.attempts).length, invitations.length]).toEqual([9, 3, 12, 5]);
  });
  it("survives its own table, has one name for each studio and no address or id that could reach anybody", () => {
    expect(sampleFromRows(JSON.parse(JSON.stringify(sampleRows(sample))))).toEqual(sample);
    expect(new Set(book.studios.map((s) => s.name)).size).toBe(book.studios.length);
    const text = JSON.stringify(sampleRows(sample));
    expect(text.match(/[\w.]+@[\w.]+/g)!.every((a) => a.endsWith("@example.test"))).toBe(true);
    expect(text).not.toMatch(/"(?:cus|sub|in|re|pi|ch|acct|price)_/);
  });
});

const entry = (e: Partial<MoneyEntry>): MoneyEntry => ({ id: "e", kind: "payment", source: "subscription", studioId: "s", at: "2026-12-10T15:00:00Z", currency: "USD", totalCents: 11300, taxCents: 1300, taxes: [{ place: "CA-ON", tax: "HST", cents: 1300 }], taxOff: false, record: "r", settled: true, ...e });
const change = (c: Partial<SubscriptionChange>): SubscriptionChange => ({ studioId: "s", at: "2026-10-01T15:00:00Z", state: "active", plan: "solo", monthlyCents: 4900, currency: "USD", endsAt: null, ...c });
const small = (b: Partial<Book>): Book => ({ now: SAMPLE_NOW, mode: "test", entries: [], changes: [], studios: [], people: [], costs: [], compared: { state: "ok", at: null, coversFrom: null }, unread: [], ...b });

describe("the definitions", () => {
  it("keeps tax out of revenue and never adds two currencies", () => {
    const b = small({ entries: [entry({}), entry({ id: "cad", currency: "CAD", totalCents: 5000, taxCents: 0 })] });
    expect(revenueOf(b, december, "USD").total.net).toEqual({ state: "value", amount: 10000 });
    expect(revenueOf(b, december, "CAD").total.net).toEqual({ state: "value", amount: 5000 });
  });
  it("tells no money from money it could not read or not split", () => {
    expect(revenueOf(small({}), december, "USD").total.net).toEqual({ state: "value", amount: 0 });
    expect(revenueOf(small({ unread: ["money"] }), december, "USD").total.net).toEqual({ state: "failed" });
    expect(revenueOf(small({ entries: [entry({}), entry({ id: "x", taxCents: null })] }), december, "USD").total.net).toEqual({ state: "incomplete", amount: 10000, missing: 1 });
    expect(revenueOf(small({ entries: [entry({ source: "platform_fee", settled: false, taxCents: 0, totalCents: 50 })] }), december, "USD").fees.net).toEqual({ state: "incomplete", amount: 50, missing: 1 });
  });
  it("gives a won dispute and a failed refund back", () => {
    const back = (["refund", "refund_failed", "dispute", "dispute_won"] as const).map((kind, i) => entry({ id: "b" + i, kind }));
    expect(amountOf(revenueOf(small({ entries: [entry({}), ...back] }), december, "USD").total.net)).toBe(10000);
    expect(amountOf(taxOf(small({ entries: [entry({}), back[0]!] }), december, "USD", "CA").net)).toBe(0);
  });
  it("a planned end stays paying, a failed payment is not a loss, and a return is not new", () => {
    const b = small({ changes: [
      change({ studioId: "ends", endsAt: "2027-01-01T00:00:00Z" }), change({ studioId: "late" }), change({ studioId: "late", at: "2026-12-05T00:00:00Z", state: "past_due" }),
      change({ studioId: "gone" }), change({ studioId: "gone", at: "2026-12-06T00:00:00Z", state: "ended" }),
      change({ studioId: "back" }), change({ studioId: "back", at: "2026-11-06T00:00:00Z", state: "ended" }), change({ studioId: "back", at: "2026-12-07T00:00:00Z" }),
      change({ studioId: "new", at: "2026-12-08T00:00:00Z" }), change({ studioId: "zero", monthlyCents: 0 }),
    ] });
    const m = movementOf(b, december);
    expect(m).toMatchObject({ opening: 3, joined: ["new"], returned: ["back"], lost: ["gone"], unpaid: ["late"], closing: 3 });
    expect(m.opening + m.joined.length + m.returned.length - m.lost.length - m.unpaid.length).toBe(m.closing);
  });
  it("counts a person in two studios once", () => {
    const studios = ["a", "b"].map((id) => ({ id, name: id, access: "free" as const, grandfathered: false, trialUntil: null, country: null, region: null, createdAt: SAMPLE_NOW, renewsAt: null, subscription: null }));
    const b = small({ studios, people: [{ key: "p", studioId: "a", role: "practitioner", joinedAt: SAMPLE_NOW, lastUsedAt: null }, { key: "p", studioId: "b", role: "owner", joinedAt: SAMPLE_NOW, lastUsedAt: SAMPLE_NOW }] });
    expect(usersOf(b, b.studios)).toEqual({ total: 1, active: 1, roles: { owner: 1, practitioner: 0, receptionist: 0 } });
  });
});

describe("the periods", () => {
  it("cuts days in Toronto, also when the clocks change", () => {
    expect(new Date(startOfDay("2026-12-01")).toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect((endOfDay("2026-11-01") - startOfDay("2026-11-01")) / 3_600_000).toBe(25);
  });
  it("compares like with like", () => {
    expect(december).toMatchObject({ from: "2026-12-01", to: "2026-12-24", before: { from: "2026-11-01", to: "2026-11-24" } });
    expect(periodOf("mtd", "2026-03-31").before).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodOf("last-month", "2026-03-31")).toMatchObject({ from: "2026-02-01", to: "2026-02-28", before: { from: "2026-01-01", to: "2026-01-31" } });
    expect(periodOf("qtd", "2026-12-24")).toMatchObject({ from: "2026-10-01", before: { from: "2026-07-01", to: "2026-09-24" } });
    expect(periodOf("7d", "2026-12-24")).toMatchObject({ from: "2026-12-18", before: { from: "2026-12-11", to: "2026-12-17" } });
    expect(shiftMonths("2026-01-31", 1)).toBe("2026-02-28");
  });
  it("refuses a broken address without failing", () => {
    for (const params of [{ period: "custom" }, { period: "custom", from: "2026-13-40", to: "2026-12-01" }, { period: "custom", from: "2026-12-09", to: "2026-12-01" }, { period: "x", currency: "usd;" }]) {
      expect(readFilters(params, now)).toMatchObject({ currency: "USD", period: { key: "mtd" } });
    }
    expect(readFilters({ period: "custom", from: "2026-12-01", to: "2030-01-01", currency: "CAD" }, now)).toMatchObject({ currency: "CAD", period: { key: "custom", to: "2026-12-24" } });
  });
  it("cuts bars without a gap or an overlap", () => {
    for (const view of ["period", "days", "months"] as const) {
      const cut = bucketsOf(periodOf("ytd", "2026-12-24"), view);
      cut.slice(1).forEach((b, i) => expect(startOfDay(b.from)).toBe(endOfDay(cut[i]!.to)));
      expect(cut.at(-1)!.to).toBe("2026-12-24");
    }
    expect(longRange(december)).toBe("December 1–24, 2026");
  });
  it("writes money as a person reads it", () => {
    expect([508000, -8000, 38650, 0, 100000000].map((c) => moneyText(c))).toEqual(["$5,080", "−$80", "$386.50", "$0", "$1,000,000"]);
  });
});
