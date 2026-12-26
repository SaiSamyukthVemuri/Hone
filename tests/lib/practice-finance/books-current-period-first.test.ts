import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: [] as string[], gates: new Map<string, Promise<void>>(), failing: new Set<string>(), throwing: false, seq: [] as string[], recurring: [] as Record<string, unknown>[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/rollouts/unpaid-switch", () => ({ unpaidBalancesEnabled: () => false }));
vi.mock("@/lib/finance/statement-read", () => ({
  loadStatementView: async (_p: unknown, _s: unknown, month: string) => {
    h.asked.push(month);
    await h.gates.get(month);
    if (h.throwing) throw new Error("connection lost");
    if (h.failing.has(month)) return { access: "granted", ok: false };
    return { access: "granted", ok: true, statement: statementFor(month), visitInfo: Object.fromEntries([1, 2, 3].map((n) => [`${month}-${n}`, { minutes: 30 * n }])), practitionerNames: { p1: "Robin", p2: "Noa" } };
  },
}));

import { firstMonths, withOlder } from "@/lib/practice-finance/older-books";
import { buildOverview } from "@/lib/practice-finance/overview";
import { comparisonFor, periodFor, type PeriodPreset } from "@/lib/practice-finance/period";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { loadPracticeFinance, readRevenueBook } from "@/lib/practice-finance/repository";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import { buildStatement, type StatementCardRow } from "@/lib/finance/statement";

const card = (appointmentId: string, amountCents: number, full: boolean): StatementCardRow => ({
  appointmentId, chargeReason: "session_payment", status: "succeeded", amountCents, currency: "cad",
  refundStatus: full ? "succeeded" : null, refundAmountCents: full ? amountCents : null, providerRefundStatus: full ? "succeeded" : null,
  stripeRefundId: full ? "re_1" : null, cumulativeFullRefundVerified: full, stripeLivemode: true,
});
// Three visits a month whose amounts depend on the month: a card payment, a card payment given back, and cash with a part given back.
function statementFor(month: string) {
  const n = Number(month.slice(0, 4)) * 12 + Number(month.slice(5));
  return buildStatement({
    studioCurrency: "cad",
    appointments: [1, 2, 3].map((d) => ({ id: `${month}-${d}`, practitionerId: d === 3 ? "p2" : "p1", startsAt: `${month}-0${d}T15:00:00Z` })),
    cardRows: [card(`${month}-1`, 10000 + n, false), card(`${month}-2`, 7000 + n, true)],
    settlementRows: [{ appointmentId: `${month}-3`, method: "paid_cash", amountCents: 9000 + 3 * n, currency: "cad" }, { appointmentId: `${month}-3`, method: "partial_refund", amountCents: 1000, currency: "cad" }] as never,
    legacyFeeRows: [],
  });
}

const TODAY = new Date("2026-12-26T17:00:00Z");
const who = { practitioner: { id: "p1", role: "owner" }, studio: { id: "s1", name: "Example studio", timezone: "America/Toronto" } } as const;

// A tiny stand-in for the database: every table is empty except the repeating costs and the team.
function database() {
  const rowsOf = (table: string): unknown[] => table === "practice_recurring_expenses" ? h.recurring : table === "practitioners" ? [{ id: "p1", display_name: "Robin", active: true }] : [];
  const query = (table: string) => {
    let from = 0;
    const answer = () => { h.seq.push(table); const rows = rowsOf(table); return { data: from ? [] : rows, count: rows.length, error: null }; };
    const chain: Record<string, unknown> = {};
    for (const name of ["select", "eq", "gte", "lte", "is", "in", "not", "order", "limit", "insert", "update"]) chain[name] = () => chain;
    chain.range = (a: number) => { from = a; return chain; };
    chain.maybeSingle = async () => { h.seq.push(table); return { data: table === "studios" ? { created_at: "2025-01-01T00:00:00Z" } : null, error: null }; };
    chain.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(answer).then(ok, bad);
    return chain;
  };
  return { from: query } as never;
}
const load = async () => {
  const r = await loadPracticeFinance(who as never, { country: "CA", currency: "CAD" }, 12, database());
  if (r.access !== "granted" || !r.ok) throw new Error("not loaded " + JSON.stringify(r));
  return r.data;
};
const FIRST = ["2025-12", "2026-11", "2026-12"];

beforeEach(() => { vi.useFakeTimers({ now: TODAY, toFake: ["Date"] }); h.asked = []; h.seq = []; h.gates.clear(); h.failing.clear(); h.throwing = false; h.recurring = []; });

describe("Books shows the current period before the older months are read", () => {
  it("needs this month, the month before and the same month last year", () => {
    expect(firstMonths("2026-12")).toEqual(FIRST);
    expect(firstMonths("2026-01")).toEqual(["2025-01", "2025-12", "2026-01"]);
  });

  it("answers while every older month is still being read, and names those months", async () => {
    let open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    for (let y = 2025; y <= 2026; y++) for (let m = 1; m <= 12; m++) { const k = `${y}-${String(m).padStart(2, "0")}`; if (!FIRST.includes(k)) h.gates.set(k, gate); }
    const data = await load();
    expect(data.revenue.months.map((m) => m.month)).toEqual(FIRST);
    expect(data.loadingMonths).toHaveLength(21);
    expect(data.activity.status).toBe("unavailable");
    open();
    const whole = withOlder(data, await data.older!);
    expect(whole.revenue.months).toHaveLength(24);
    expect(whole.loadingMonths).toEqual([]);
    expect(whole.activity.status).toBe("available");
  });

  it("gives this month and its comparisons at once, the same figures as with every month", async () => {
    const data = await load();
    const whole = withOlder(data, await data.older!);
    const see = (d: PracticeFinanceData) => {
      const period = periodFor("this-month", d.todayLocal, { start: d.todayLocal, end: d.todayLocal });
      const o = buildOverview({ currency: "CAD", revenue: d.revenue, expenses: [], period, comparison: comparisonFor(period, d.todayLocal, "this-month"), trendMonths: [] });
      if (!o.ok) throw new Error("refused");
      return o;
    };
    expect(see(data)).toEqual(see(whole));
    expect(see(data).previous).not.toBeNull();
    expect(see(data).lastYear).not.toBeNull();
  });

  it("ends with exactly the months, tax, refunds and entries of one full read, each once", async () => {
    const data = await load();
    const whole = withOlder(data, await data.older!);
    expect(new Set(h.asked).size).toBe(24);
    expect(h.asked).toHaveLength(24);
    const months = whole.revenue.months.map((m) => m.month);
    const full = await readRevenueBook(who as never, "CAD", months, database());
    expect(whole.revenue).toEqual(full);
    for (const preset of ["this-month", "last-month", "this-quarter", "last-quarter", "this-year", "last-year"] as PeriodPreset[]) {
      const period = periodFor(preset, data.todayLocal, { start: data.todayLocal, end: data.todayLocal });
      const one = buildProfitAndLoss({ currency: "CAD", period, revenue: whole.revenue, expenses: [] });
      expect(one).toEqual(buildProfitAndLoss({ currency: "CAD", period, revenue: full, expenses: [] }));
    }
    const year = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-01-01", end: "2026-12-31" }, revenue: whole.revenue, expenses: [] });
    expect(year.ok && year.total.refundsCents).toBeGreaterThan(0);
  });

  it("refuses a longer period while a month is missing, never adds it up as zero", async () => {
    const data = await load();
    const year = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-01-01", end: "2026-12-31" }, revenue: data.revenue, expenses: [] });
    expect(year).toMatchObject({ ok: false, reason: "revenue_unavailable" });
    await data.older;
  });

  it("shows an older month that cannot be read as unavailable, also when the whole read breaks off", async () => {
    h.failing.add("2026-03");
    const data = await load();
    expect(withOlder(data, await data.older!).revenue.months.find((m) => m.month === "2026-03")).toEqual({ month: "2026-03", status: "unavailable", totals: null });

    let open = () => {};
    h.failing.clear();
    h.gates.set("2025-01", new Promise<void>((r) => { open = r; }));
    const again = await load();
    h.throwing = true;
    open();
    const broken = withOlder(again, await again.older!);
    expect(broken.loadingMonths).toEqual([]);
    expect(broken.revenue.months.filter((m) => m.status === "exact").map((m) => m.month)).toEqual(FIRST);
    expect(broken.activity.status).toBe("unavailable");
  });
});

it("keeps the fresh month when an older read also holds it, so nothing is counted twice", async () => {
  const data = await load();
  const older = await data.older!;
  const stale = { ...older, revenue: { months: [...older.revenue.months, { ...data.revenue.months[2]!, totals: null, status: "unavailable" as const }], entries: [...older.revenue.entries, ...data.revenue.entries] } };
  expect(withOlder(data, stale).revenue).toEqual(withOlder(data, older).revenue);
});

describe("the repeating costs are read once when nothing is due", () => {
  const cost = (next: string) => ({ id: "r1", studio_id: "s1", frequency: "m", next_date: next, anchor_day: 1, end_date: null, first_receipt_id: null, occurrences: 1, paused: false, vendor: "Rent", category_key: "rent", total_cents: 1000, tax_cents: 0, tax_recoverable: false, business_use_percent: 100, currency: "CAD", payment_method: "card", notes: null });
  const reads = () => h.seq.filter((t) => t === "practice_recurring_expenses").length;

  it("does not post or read again when the next date is ahead", async () => {
    h.recurring = [cost("2027-01-01")];
    const data = await load();
    await data.older;
    // One read for the costs, one for the receipts reserved by them.
    expect(reads()).toBe(2);
  });

  it("still posts what is due, and refuses totals while a due cost is not posted", async () => {
    h.recurring = [cost("2026-12-01")];
    const r = await loadPracticeFinance(who as never, { country: "CA", currency: "CAD" }, 12, database());
    expect(r).toEqual({ access: "granted", ok: false, recurringIncomplete: true });
    expect(h.seq.filter((t) => t === "practice_expenses").length).toBeGreaterThan(0);
  });
});
