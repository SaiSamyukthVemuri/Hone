import { describe, expect, it } from "vitest";

import { openBook, type Source } from "@/lib/commissions/book";
import type { Visit } from "@/lib/commissions/engine";
import { parseMoney, parsePercent, percentText } from "@/lib/commissions/input";
import { byPerson, byService, filterQuery, linesCsvRows, nextPeriod, readFilters, shown, sums } from "@/lib/commissions/report";
import { describePay, describeRules, entrySteps, entryTitle, money, percent } from "@/lib/commissions/words";

const KNOWN = { practitioners: ["a", "b"], services: ["s1"] };
const visit = (id: string, on: string, gross: number, x: Partial<Visit> = {}): Visit => ({
  id, on, at: `${on}T14:00:00Z`, status: "completed", elapsed: 60, booked: "a", service_id: "s1", service: "Electrolysis 60", modality: "electrolysis", client_id: "c1", chart: [{ who: "a", minutes: 60 }], set: null,
  events: [{ key: `card:${id}`, type: "payment", method: "card", of: null, at: `${on}T15:00:00Z`, on, gross, tax: null, bill: null, currency: "cad", confirmed: true }], ...x,
});
const source = (visits: Visit[], x: Partial<Source> = {}): Source => ({
  settings: { enabled: true, tracks_from: "2026-01-01", period_kind: "month", period_anchor: "2024-01-01", practitioner_access: true, revision: 1, updated_at: "" }, today: "2026-05-15", fingerprint: "f", currency: "cad",
  visits, agreements: [{ id: "g", practitioner_id: null, version: 1, effective_from: "2026-01-01", effective_to: null, rules: [{ id: "all", for: { all: true }, pay: { type: "percent", bps: 4000 } }] }], adjustments: [], statements: [], ...x,
});

describe("filters live in the address", () => {
  it("reads every quick range from the studio's own day", () => {
    const range = (r: string) => readFilters({ range: r }, "2026-05-15", KNOWN).period;
    expect(range("this-month")).toEqual({ start: "2026-05-01", end: "2026-05-31" });
    expect(range("last-month")).toEqual({ start: "2026-04-01", end: "2026-04-30" });
    expect(range("this-week")).toEqual({ start: "2026-05-11", end: "2026-05-17" });
    expect(range("last-week")).toEqual({ start: "2026-05-04", end: "2026-05-10" });
    expect(readFilters({ range: "last-month" }, "2026-01-02", KNOWN).period).toEqual({ start: "2025-12-01", end: "2025-12-31" });
  });
  it("falls back to this month and no filter for anything it doesn't know", () => {
    const want = { range: "this-month", period: { start: "2026-05-01", end: "2026-05-31" }, practitioner: null, service: null, state: null };
    for (const p of [{}, { range: "x" }, { range: "custom" }, { range: "custom", from: "2026-05-09", to: "2026-05-01" }, { range: "custom", from: "2026-02-31", to: "2026-05-01" }, { range: "custom", from: "1900-01-01", to: "2026-05-01" }, { who: "someone-else", service: "other", state: "all" }, { range: ["last-month", "this-week"] }])
      expect(readFilters(p, "2026-05-15", KNOWN)).toMatchObject(want);
    expect(readFilters({ range: "custom", from: "2020-01-01", to: "2026-05-01" }, "2026-05-15", KNOWN).notice).toBe("Dates can cover up to three years. Showing this month.");
    expect(readFilters({}, "2026-05-15", KNOWN).notice).toBeUndefined();
  });
  it("survives a round trip through the address", () => {
    const f = readFilters({ range: "custom", from: "2026-03-02", to: "2026-04-05", who: "b", service: "s1", state: "to-pay" }, "2026-05-15", KNOWN);
    expect(readFilters(Object.fromEntries(new URLSearchParams(filterQuery(f))), "2026-05-15", KNOWN)).toEqual(f);
    expect(filterQuery(readFilters({}, "2026-05-15", KNOWN))).toBe("");
  });
});

describe("report rows", () => {
  const s = source([visit("v1", "2026-05-02", 10000), visit("v2", "2026-05-03", 20000, { service_id: null, service: null }), visit("v3", "2026-05-04", 5000, { status: "confirmed" }), visit("v4", "2026-04-04", 7000)]);
  const book = openBook(s);
  const f = readFilters({}, "2026-05-15", KNOWN);
  it("adds up the same way in the totals, by person and by service", () => {
    const entries = shown(s, book, "cad", f);
    expect(sums(entries)).toEqual({ qualifying: 30000, earned: 12000, adjustments: 0, commission: 12000, pending: 2000 });
    expect(byPerson(s, book, "cad", entries, f.period)).toEqual([{ id: "a", qualifying: 30000, earned: 12000, adjustments: 0, commission: 12000, pending: 2000, paid: 0, outstanding: 14800, overpaid: 0 }]);
    expect(byService(s, entries).map((r) => [r.name, r.commission])).toEqual([["No service", 8000], ["Electrolysis 60", 4000]]);
  });
  it("narrows by service, and leaves pending money out when asking about statements", () => {
    expect(sums(shown(s, book, "cad", { ...f, service: "s1" })).commission).toBe(4000);
    expect(sums(shown(s, book, "cad", { ...f, state: "open" }))).toMatchObject({ commission: 12000, pending: 0 });
    expect(shown(s, book, "cad", { ...f, state: "paid" })).toEqual([]);
    expect(shown(s, book, "usd", f)).toEqual([]);
  });
  it("offers the oldest open period first, then the one after the last statement", () => {
    expect(nextPeriod(s, book, "a", "cad")).toEqual({ start: "2026-04-01", end: "2026-04-30" });
    const closed = { ...book, closedThrough: new Map([["a|cad", "2026-04-20"]]) };
    expect(nextPeriod(s, closed, "a", "cad")).toEqual({ start: "2026-04-21", end: "2026-04-30" });
  });
  it("writes a CSV row with the working, and no client", () => {
    const [row] = linesCsvRows(shown(s, book, "cad", f), new Map([["a", "Ava"]]), entrySteps, entryTitle, new Map([["v1", "Electrolysis 60"]]));
    expect(row).toEqual({ Date: "2026-05-02", Practitioner: "Ava", Type: "Card payment", Service: "Electrolysis 60", Currency: "CAD", "Counts toward commission": "100.00", Commission: "40.00", Status: "Open", "How it was worked out": "Paid: $100.00; Counts toward commission: $100.00; Rate: 40%" });
    expect(JSON.stringify(row)).not.toContain("c1");
  });
});

describe("words", () => {
  it("describes each kind of rate", () => {
    expect([percent(4000), percent(4050), percent(33), percent(10000), percent(0)]).toEqual(["40%", "40.5%", "0.33%", "100%", "0%"]);
    expect(describePay({ type: "tiers", tiers: [{ from_cents: 0, bps: 3500 }, { from_cents: 500000, bps: 4500 }] }, "cad")).toBe("35%, then 45% above $5,000.00 in a month");
    expect(describeRules([{ id: "x", for: { services: ["s1", "gone"] }, pay: { type: "percent", bps: 4500 } }, { id: "all", for: { all: true }, pay: { type: "none" } }], new Map([["s1", "Electrolysis 60"]]), "cad")).toEqual(["Electrolysis 60, A removed service: 45%", "Everything else: No commission"]);
    expect(money(-123456, "cad")).toBe("-$1,234.56");
  });
  it("a practitioner's own view of a shared visit shows neither the payment, the pool nor the split", () => {
    const people = [{ who: "a", minutes: 60 }, { who: "b", minutes: 30 }];
    const pooled = openBook(source([visit("v", "2026-05-02", 30000, { set: { version: 1, mode: "pool", pool_bps: 4000, split: "time", people } })])).entries.find((e) => e.practitioner === "a")!;
    expect(entrySteps(pooled)).toEqual(["Paid: $300.00", "Share of the time: 60 of 90 min", "Shared pool: 40%"]);
    expect(entrySteps(pooled, true)).toEqual(["Shared visit, your 60 min"]);
    const custom = openBook(source([visit("v", "2026-05-02", 30000, { set: { version: 1, mode: "own_rates", pool_bps: null, split: "custom", people: people.map((p, i) => ({ ...p, share_bps: i ? 3000 : 7000 })) } })])).entries.find((e) => e.practitioner === "a")!;
    expect(entrySteps(custom, true).join()).not.toMatch(/300|70%/);
  });
});

describe("typed amounts", () => {
  it("reads rates from 0 to 100 with two decimals, and nothing else", () => {
    expect(["40", "40.5", " 33.33% ", "0", "100"].map(parsePercent)).toEqual([4000, 4050, 3333, 0, 10000]);
    for (const x of ["", "101", "100.01", "-1", "4.555", "abc", "1e2", "40%%"]) expect([x, parsePercent(x)]).toEqual([x, null]);
    expect(percentText(4050)).toBe("40.5");
  });
  it("reads amounts, with a minus sign only where one is allowed", () => {
    expect(["25", "$1,250.50", "0.05"].map((x) => parseMoney(x))).toEqual([2500, 125050, 5]);
    for (const x of ["", "-5", "1,2,3", "5.555", "5 000", "1e3"]) expect([x, parseMoney(x)]).toEqual([x, null]);
    expect(parseMoney("-$50.00", true)).toBe(-5000);
  });
});
