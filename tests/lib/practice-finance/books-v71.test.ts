import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { budgetView } from "@/lib/practice-finance/budgets";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import { checkCurrency, mismatchSummary } from "@/lib/practice-finance/currency";
import { drill } from "@/lib/practice-finance/drill";
import { canRecoverTax, expenseParts, validateExpense, type ExpenseFormInput } from "@/lib/practice-finance/expense";
import { validateIncome, type ExternalIncome } from "@/lib/practice-finance/income";
import { parseMoneyText } from "@/lib/practice-finance/money-text";
import { buildOverview } from "@/lib/practice-finance/overview";
import { columnsReady, guessCategoryMap, parseSourceMonth, guessColumns, incomeSourceCategories, planImport, sourceCategories } from "@/lib/practice-finance/notion-import";
import { buildProfitability, cancellationFacts, type AppointmentFact } from "@/lib/practice-finance/profitability";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { revenueForPeriod, sumEntries, type RevenueBook, type RevenueEntry } from "@/lib/practice-finance/revenue";
import { parseCsv } from "@/lib/vendor/freshbos/csv";

import { expense } from "./fixtures";

const MARCH = { start: "2026-03-01", end: "2026-03-31" };
const book = (entries: RevenueEntry[]): RevenueBook => ({ entries, months: ["2026-03"].map((month) => ({ month, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(month))) })) });
const entry = (over: Partial<RevenueEntry>): RevenueEntry => ({ date: "2026-03-10", practitionerId: "p-avery", practitioner: "Avery", grossCollectedCents: 0, refundsCents: 0, netCollectedCents: 0, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 0, taxCollectedCents: null, ...over });
const form = (over: Partial<ExpenseFormInput>): ExpenseFormInput => ({ incurredOn: "2026-03-05", vendor: "Medline", categoryKey: "ppe", total: "113.00", tax: "13.00", taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "", ...over });
const appt = (id: string, over: Partial<AppointmentFact>): AppointmentFact => ({ id, localDate: "2026-03-10", status: "completed", practitionerId: "p-avery", practitioner: "Avery", startsAt: "2026-03-10T14:00:00Z", endsAt: "2026-03-10T15:00:00Z", createdAt: "2026-03-01T00:00:00Z", cancelledAt: null, treatments: [], feeChargedCents: 0, ...over });
const T = (hhmm: string, day = "2026-03-10") => `${day}T${hhmm}:00Z`;

describe("issue 1: Willow's own Notion columns", () => {
  const csv = readFileSync(path.join(__dirname, "fixtures/willow-notion-columns-synthetic.csv"), "utf8");
  const rows = parseCsv(csv);
  const columns = guessColumns(Object.keys(rows[0]!));

  it("maps Name, Date, Month, Total Cost, Expense Categories, Invoice, Total Amount and Income Categories", () => {
    expect(columns).toEqual({ date: "Date", month: "Month", amount: "Total Cost", incomeAmount: "Total Amount", category: "Expense Categories", incomeCategory: "Income Categories", description: "Name", receipt: "Invoice" });
    expect(columnsReady(columns)).toBe(true);
    expect(columnsReady({ date: "Date", amount: "Total Cost" })).toBe(false);
  });

  it("guesses Chloe's categories, and income categories only from the income column", () => {
    const names = sourceCategories(rows, columns);
    const map = guessCategoryMap(names, DEFAULT_EXPENSE_CATEGORIES, incomeSourceCategories(rows, columns));
    expect(map["Supplies & Equipment"]).toEqual({ kind: "expense", key: "supplies" });
    expect(map["Software subscriptions"]).toEqual({ kind: "expense", key: "software" });
    expect(map.Electrolysis).toEqual({ kind: "income", key: "electrolysis" });
    expect(map.Retail).toEqual({ kind: "income", key: "retail" });
    expect(guessCategoryMap(["Gift cards"], DEFAULT_EXPENSE_CATEGORIES, new Set(["Gift cards"]))).toEqual({});
  });

  const plan = (bankAmounts?: Record<number, string>) => {
    const names = sourceCategories(rows, columns);
    return planImport({
      rows, columns, categoryMap: guessCategoryMap(names, DEFAULT_EXPENSE_CATEGORIES, incomeSourceCategories(rows, columns)), currency: "CAD", todayLocal: "2026-12-19",
      honeRevenueFrom: "2025-03-01", categories: DEFAULT_EXPENSE_CATEGORIES, existingExpenses: [], existingIncome: [], ...(bankAmounts ? { bankAmounts } : {}),
    });
  };

  it("classifies all 14 rows and reconciles to the cent, counting refunds as negatives", () => {
    const p = plan();
    expect(p.totals).toEqual({
      ready: { count: 7, cents: 21570 + 209050 + 8500 - 4520 + 812000 + 14000 - 2500 },
      duplicate: { count: 0, cents: 0 }, covered_by_hone: { count: 1, cents: 940000 },
      needs_bank_amount: { count: 1, cents: 0 }, skipped: { count: 0, cents: 0 }, error: { count: 5, cents: 5000 + 1000 + 1200 },
    });
    expect(p.sourceCents).toBe(2005300);
    expect(p.otherCurrencies).toEqual({ USD: 2900 });
    expect(p.balanced).toBe(true);
    const by = (line: number) => p.rows.find((r) => r.line === line)!;
    expect(by(6).expense).toMatchObject({ refund: true, total: "45.20", categoryKey: "supplies" });
    expect(by(7).income).toMatchObject({ categoryKey: "electrolysis", amount: "8120.00" });
    expect(by(9).income).toMatchObject({ refund: true, amount: "25.00", categoryKey: "retail" });
    expect(by(2).receiptReference).toBe("ballet-jan.pdf");
    expect(by(11).reason).toMatch(/Date \(2025-02-03\) and Month \(January 2025\) don't agree/);
    expect(by(12).reason).toMatch(/two different currencies/);
    expect(by(13).reason).toMatch(/dot for cents/);
    expect(by(14).reason).toMatch(/both a cost and an income amount/);
    expect(by(15).reason).toMatch(/Month \(2026-13\) isn't a real month/);
  });

  it("a foreign row imports only with the bank amount, keeping the original", () => {
    const p = plan({ 5: "39.12" });
    const row = p.rows.find((r) => r.line === 5)!;
    expect(row.status).toBe("ready");
    expect(row.cents).toBe(3912);
    expect(row.original).toEqual({ currency: "USD", cents: 2900 });
    expect(row.expense).toMatchObject({ total: "39.12", foreignCurrency: "USD", foreignAmount: "29.00" });
    const v = validateExpense({ ...row.expense!, receiptId: null, receiptSha256: null }, "CAD", "2026-12-19");
    expect(v.ok && v.draft).toMatchObject({ currency: "CAD", totalCents: 3912, originalCurrency: "USD", originalAmountCents: 2900 });
    expect(plan({ 5: "US$39.12" }).rows.find((r) => r.line === 5)!.status).toBe("needs_bank_amount");
  });
});

describe("V7.2: the optional Month column", () => {
  const one = (month: string) => planImport({
    rows: [{ Date: "January 8, 2025", Month: month, "Total Cost": "CA$10.00", "Expense Categories": "Insurance" }],
    columns: { date: "Date", month: "Month", amount: "Total Cost", category: "Expense Categories" }, categoryMap: { Insurance: { kind: "expense", key: "insurance" } },
    currency: "CAD", todayLocal: "2026-12-19", honeRevenueFrom: null, categories: DEFAULT_EXPENSE_CATEGORIES, existingExpenses: [], existingIncome: [],
  }).rows[0]!;
  it.each(["", "   ", "January 2025", "Jan 2025", "january 2025", "2025-01", "2025-1", "January 8, 2025"])("accepts %j", (m) => {
    expect(one(m).status).toBe("ready");
  });
  it.each(["2026-13", "2025-00", "Janxyz 2025", "Smarch 2025", "13/2025", "2025", "next month"])("rejects the unreadable month %j", (m) => {
    expect(one(m)).toMatchObject({ status: "error", reason: expect.stringContaining("isn't a real month") });
  });
  it.each(["February 2025", "2025-02", "December 2024"])("rejects the mismatched month %j", (m) => {
    expect(one(m)).toMatchObject({ status: "error", reason: expect.stringContaining("don't agree") });
  });
  it("reads month names strictly", () => {
    expect(parseSourceMonth("Sept 2025")).toBe("2025-09");
    expect(parseSourceMonth("Septembre 2025")).toBeNull();
    expect(parseSourceMonth("2026-13")).toBeNull();
  });
});

describe("issue 2: currency text", () => {
  const ok = (text: string, studio: string) => { const r = parseMoneyText(text, studio); if (!r.ok) throw new Error(`${text}: ${r.reason}`); return [r.cents, r.currency, r.explicit]; };
  it.each([
    ["CA$97.61", "CAD", [9761, "CAD", true]], ["C$97.61", "CAD", [9761, "CAD", true]], ["CAD 97.61", "CAD", [9761, "CAD", true]], ["97.61 CAD", "CAD", [9761, "CAD", true]],
    ["$97.61", "CAD", [9761, "CAD", false]], ["97.61", "CAD", [9761, "CAD", false]], ["$97.61", "USD", [9761, "USD", false]],
    ["US$97.61", "CAD", [9761, "USD", true]], ["USD 97.61", "CAD", [9761, "USD", true]], ["CA$97.61", "USD", [9761, "CAD", true]],
    ["-CA$97.61", "CAD", [-9761, "CAD", true]], ["CA$-97.61", "CAD", [-9761, "CAD", true]], ["(CA$97.61)", "CAD", [-9761, "CAD", true]], ["$-1,234.50", "CAD", [-123450, "CAD", false]],
    ["\u221297.61", "CAD", [-9761, "CAD", false]], ["€12.00", "CAD", [1200, "EUR", true]],
  ])("%s in a %s studio", (text, studio, want) => {
    expect(ok(text, studio)).toEqual(want);
  });
  it.each([["US$10.00 CAD", /two different currencies/], ["97,61", /dot for cents/], ["12,34,567.00", /dot for cents/], ["XYZ 5.00", /isn't recognised/], ["-(5.00)", /two minus signs/], ["abc", /couldn't be read/]])("refuses %s", (text, why) => {
    const r = parseMoneyText(text, "CAD");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(why);
  });
});

describe("studio currency, foreign purchases and tax settings", () => {
  it("records a foreign purchase at the bank amount and keeps the receipt amount", () => {
    const v = validateExpense(form({ total: "301.42", tax: "", taxRecoverable: false, foreignCurrency: "USD", foreignAmount: "215.70" }), "CAD", "2026-12-19");
    expect(v.ok && v.draft).toMatchObject({ currency: "CAD", totalCents: 30142, originalCurrency: "USD", originalAmountCents: 21570 });
    const same = validateExpense(form({ foreignCurrency: "CAD", foreignAmount: "10.00" }), "CAD", "2026-12-19");
    expect(same.ok ? null : same.errors.foreignCurrency).toMatch(/already in CAD/);
    const none = validateExpense(form({ foreignCurrency: "USD", foreignAmount: "" }), "CAD", "2026-12-19");
    expect(none.ok ? null : none.errors.foreignAmount).toMatch(/amount on the receipt in USD/);
  });

  it("a US studio needs no setting: amounts are USD, and a Canadian purchase is the foreign one", () => {
    const v = validateExpense(form({ total: "50.00", tax: "4.00", foreignCurrency: "CAD", foreignAmount: "68.00" }), "usd", "2026-12-19", DEFAULT_EXPENSE_CATEGORIES, { country: "US", registered: null });
    expect(v.ok && v.draft).toMatchObject({ currency: "USD", originalCurrency: "CAD", taxRecoverable: false });
  });

  it("tax treatment follows the studio's country and registration, never the currency", () => {
    expect(canRecoverTax({ country: "CA", registered: true })).toBe(true);
    expect(canRecoverTax({ country: "CA", registered: null })).toBe(true);
    expect(canRecoverTax({ country: "CA", registered: false })).toBe(false);
    expect(canRecoverTax({ country: "US", registered: true })).toBe(false);
    const caUsd = validateExpense(form({ foreignCurrency: "USD", foreignAmount: "80.00" }), "CAD", "2026-12-19", DEFAULT_EXPENSE_CATEGORIES, { country: "CA", registered: true });
    expect(caUsd.ok && caUsd.draft.taxRecoverable).toBe(true);
    const unregistered = validateExpense(form({}), "CAD", "2026-12-19", DEFAULT_EXPENSE_CATEGORIES, { country: "CA", registered: false });
    expect(unregistered.ok && unregistered.draft.taxRecoverable).toBe(false);
  });

  it("refunds are negative, keep their tax sign, can't be split, and lower spending", () => {
    const v = validateExpense(form({ refund: true, total: "45.20", tax: "5.20" }), "CAD", "2026-12-19");
    expect(v.ok && v.draft).toMatchObject({ totalCents: -4520, taxCents: -520, taxRecoverable: true });
    const split = validateExpense(form({ refund: true, lines: [{ categoryKey: "ppe", amount: "50", tax: "" }, { categoryKey: "probes", amount: "63", tax: "" }] }), "CAD", "2026-12-19");
    expect(split.ok ? null : split.errors.lines).toMatch(/one category/);
    const parts = expenseParts(expense({ categoryKey: "ppe", totalCents: -4521, taxCents: -521, taxRecoverable: true, businessUsePercent: 50 }));
    expect(parts).toEqual([{ categoryKey: "ppe", kind: "operating", costCents: -2000, recoverableTaxCents: -261, paidCents: -2261 }]);
    const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue: book([]), expenses: [expense({ incurredOn: "2026-03-02", categoryKey: "ppe", totalCents: 11300, taxCents: 1300 }), expense({ incurredOn: "2026-03-09", categoryKey: "ppe", totalCents: -4520, taxCents: -520 })] });
    expect(pnl.ok && pnl.total.operatingTotalCents).toBe(10000 - 4000);
  });

  it("income refunds and foreign income keep their sign and original", () => {
    const r = validateIncome({ receivedOn: "2026-03-02", categoryKey: "retail", amount: "25.00", tax: "2.88", description: "Return", refund: true }, "CAD", "2026-12-19", "2025-03-01");
    expect(r.ok && r.draft).toMatchObject({ amountCents: -2500, taxCents: -288 });
    const f = validateIncome({ receivedOn: "2026-03-02", categoryKey: "retail", amount: "68.00", tax: "", description: "US client", foreignCurrency: "USD", foreignAmount: "50.00" }, "CAD", "2026-12-19", "2025-03-01");
    expect(f.ok && f.draft).toMatchObject({ currency: "CAD", amountCents: 6800, originalCurrency: "USD", originalAmountCents: 5000 });
  });

  it("reports pause, rather than drop or mix, when a record is in another currency", () => {
    const usd = expense({ currency: "USD", totalCents: 2900, vendor: "Booking software" });
    const inc: ExternalIncome = { id: "i1", receivedOn: "2026-03-01", categoryKey: "retail", amountCents: 5000, taxCents: 0, currency: "USD", description: null, importBatchId: null, voidedAt: null };
    const c = checkCurrency({ currency: "CAD", expenses: [expense({}), usd, expense({ currency: "USD", voidedAt: "2026-03-01T00:00:00Z" })], income: [inc], budgets: { monthly: [{ categoryKey: "ppe", cents: 100 }], revenueTargetMonthlyCents: null, currency: "USD" } });
    expect(c.status).toBe("needs_reconciling");
    if (c.status === "needs_reconciling") expect(c.mismatches.map((m) => [m.kind, m.currency, m.cents])).toEqual([["expense", "USD", 2900], ["income", "USD", 5000], ["budgets", "USD", 0]]);
    expect(mismatchSummary(c)).toMatch(/3 records are in a currency other than CAD/);
    expect(checkCurrency({ currency: null, expenses: [], income: [] })).toEqual({ status: "missing" });
    expect(checkCurrency({ currency: "", expenses: [], income: [] }).status).toBe("missing");
    expect(checkCurrency({ currency: "cad", expenses: [expense({})], income: [] })).toEqual({ status: "ok", currency: "CAD" });
  });

  it("budgets set in another currency are not compared", () => {
    const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue: book([]), expenses: [] });
    if (!pnl.ok) throw new Error();
    expect(budgetView({ monthly: [{ categoryKey: "ppe", cents: 100 }], revenueTargetMonthlyCents: null, currency: "USD" }, pnl.total, MARCH, DEFAULT_EXPENSE_CATEGORIES, "CAD")).toEqual({ ok: false, reason: "currency" });
    expect(budgetView({ monthly: [{ categoryKey: "ppe", cents: 100 }], revenueTargetMonthlyCents: null, currency: "CAD" }, pnl.total, MARCH, DEFAULT_EXPENSE_CATEGORIES, "CAD").ok).toBe(true);
  });
});

describe("issue 3: cancellation recovery in minutes", () => {
  const P = { start: "2026-03-01", end: "2026-03-31" };
  const late = (id: string, start: string, end: string, over: Partial<AppointmentFact> = {}) => appt(id, { status: "cancelled", startsAt: T(start), endsAt: T(end), cancelledAt: T("02:00"), ...over });
  const fill = (id: string, start: string, end: string, over: Partial<AppointmentFact> = {}) => appt(id, { startsAt: T(start), endsAt: T(end), createdAt: T("03:00"), ...over });

  it("a ten-minute visit inside a cancelled hour recovers ten minutes, not the slot", () => {
    const c = cancellationFacts([late("x", "14:00", "15:00"), fill("y", "14:20", "14:30")], P, 48);
    expect(c).toMatchObject({ lateCancels: 1, refilled: 0, partlyRefilled: 1, unfilled: 0, bookedMinutes: 60, recoveredMinutes: 10, unrecoveredMinutes: 50 });
  });

  it("overlapping replacements count each minute once", () => {
    const c = cancellationFacts([late("x", "14:00", "15:00"), fill("a", "14:00", "14:40"), fill("b", "14:20", "15:00")], P, 48);
    expect(c).toMatchObject({ refilled: 1, recoveredMinutes: 60, unrecoveredMinutes: 0 });
  });

  it("two overlapping cancelled bookings lose the practitioner's time once, and one replacement is credited once", () => {
    const c = cancellationFacts([late("x", "14:00", "15:00"), late("z", "14:30", "15:30"), fill("a", "14:30", "15:00")], P, 48);
    expect(c).toMatchObject({ lateCancels: 2, bookedMinutes: 90, recoveredMinutes: 30, unrecoveredMinutes: 60, partlyRefilled: 1, unfilled: 1 });
  });

  it("counts duplicate cancellations and their fees but only credits the uncovered minutes of each slot", () => {
    const c = cancellationFacts([
      late("z", "14:00", "15:00", { feeChargedCents: 500 }),
      late("a", "14:00", "15:00", { feeChargedCents: 300, cancelledAt: T("04:00") }),
      late("b", "14:45", "15:30"),
      fill("too-early-for-a", "14:00", "14:30"),
      fill("first", "14:40", "15:10", { createdAt: T("04:00") }),
      fill("second", "14:50", "15:20"),
    ], P, 48);
    expect(c).toMatchObject({
      lateCancels: 3, bookedMinutes: 90, recoveredMinutes: 40, unrecoveredMinutes: 50,
      partlyRefilled: 2, refilled: 0, unfilled: 0, feesOnCountedCents: 800,
    });
  });

  it("keeps simultaneous losses separate by staff and accepts a booking at the no-show start", () => {
    const c = cancellationFacts([
      late("x", "14:00", "15:00"),
      appt("n", { status: "no_show", practitionerId: "other" }),
      fill("one", "13:45", "15:15"),
      fill("two", "14:00", "14:20", { practitionerId: "other", createdAt: T("14:00") }),
      fill("before", "14:20", "15:00", { practitionerId: "other", createdAt: T("13:59") }),
    ], P, 48);
    expect(c).toMatchObject({ lateCancels: 1, noShows: 1, bookedMinutes: 120, recoveredMinutes: 80, refilled: 1, partlyRefilled: 1 });
  });

  it("uses each cancellation time even when the later visit was cancelled first", () => {
    const c = cancellationFacts([
      late("first", "14:00", "15:00", { cancelledAt: T("12:00") }),
      late("second", "15:00", "16:00", { cancelledAt: T("10:00") }),
      fill("both", "14:30", "15:30", { createdAt: T("11:00") }),
      appt("invalid", { status: "no_show", startsAt: T("12:00"), endsAt: T("13:00"), cancelledAt: "invalid" }),
    ], P, 48);
    expect(c).toMatchObject({ bookedMinutes: 180, recoveredMinutes: 30, partlyRefilled: 1, unfilled: 2 });
  });

  it("scopes losses by local date but allows a replacement from the preceding day to cross midnight", () => {
    const c = cancellationFacts([
      late("start", "00:00", "01:00", { localDate: P.start, startsAt: T("00:00", P.start), endsAt: T("01:00", P.start), cancelledAt: T("20:00", "2026-02-28") }),
      fill("previous", "23:50", "00:15", {
        localDate: "2026-02-28", startsAt: T("23:50", "2026-02-28"), endsAt: "2026-03-01T01:15:00+01:00", createdAt: T("20:00", "2026-02-28"),
      }),
      appt("end", { status: "no_show", localDate: P.end, startsAt: T("14:00", P.end), endsAt: T("15:00", P.end) }),
      late("outside", "11:00", "12:00", { localDate: "2026-04-01", feeChargedCents: 700 }),
      late("cutoff", "14:00", "15:00", { cancelledAt: T("14:00", "2026-03-08"), feeChargedCents: 400 }),
    ], P, 48);
    expect(c).toMatchObject({
      lateCancels: 1, noShows: 1, earlyCancels: 1, bookedMinutes: 120, recoveredMinutes: 15,
      partlyRefilled: 1, unfilled: 1, feesChargedCents: 400, feesOnCountedCents: 0,
    });
  });

  it("ignores invalid, empty, adjacent and same-id replacements", () => {
    const c = cancellationFacts([
      late("x", "14:00", "15:00"), late("bad", "14:00", "15:00", { endsAt: "invalid" }),
      fill("x", "14:00", "15:00"), fill("before", "13:00", "14:00"), fill("after", "15:00", "16:00"),
      fill("invalid", "14:00", "15:00", { createdAt: "invalid" }), fill("empty", "14:30", "14:30"),
      fill("reversed", "14:45", "14:15"), fill("bad-end", "14:00", "15:00", { endsAt: "invalid" }),
      fill("pending", "14:00", "15:00", { status: "confirmed" }),
    ], P, 48);
    expect(c).toMatchObject({ lateCancels: 2, bookedMinutes: 60, recoveredMinutes: 0, unfilled: 1 });
  });

  it("matches by practitioner id, never by display name, and an unassigned booking is never refilled", () => {
    const sameName = cancellationFacts([late("x", "14:00", "15:00"), fill("y", "14:00", "15:00", { practitionerId: "p-other-avery" })], P, 48);
    expect(sameName).toMatchObject({ recoveredMinutes: 0, unfilled: 1 });
    const unassigned = cancellationFacts([late("x", "14:00", "15:00", { practitionerId: null }), fill("y", "14:00", "15:00", { practitionerId: null })], P, 48);
    expect(unassigned).toMatchObject({ recoveredMinutes: 0, unfilled: 1 });
  });

  it("a replacement booked before the cancellation, or before a no-show's start, doesn't count", () => {
    const early = cancellationFacts([late("x", "14:00", "15:00"), fill("y", "14:00", "15:00", { createdAt: T("01:00") })], P, 48);
    expect(early.recoveredMinutes).toBe(0);
    const noShow = cancellationFacts([appt("n", { status: "no_show", startsAt: T("14:00"), endsAt: T("15:00") }), fill("w", "14:15", "15:00", { createdAt: T("14:05") })], P, 48);
    expect(noShow).toMatchObject({ noShows: 1, recoveredMinutes: 45, partlyRefilled: 1 });
  });

  it("fees come from Statements and are checked against the fee charges", () => {
    const fees = new Map([["n", 3000]]);
    const a = [appt("n", { status: "no_show", startsAt: T("14:00"), endsAt: T("15:00"), feeChargedCents: 3750 })];
    expect(cancellationFacts(a, P, 48, fees)).toMatchObject({ feesCollectedCents: 3000, feesChargedCents: 3750, feesSource: "statements", feesMatch: false });
    expect(cancellationFacts(a, P, 48, new Map([["n", 3750]]))).toMatchObject({ feesCollectedCents: 3750, feesMatch: true });
    expect(cancellationFacts(a, P, 48, null)).toMatchObject({ feesCollectedCents: 3750, feesSource: "charges" });
  });

  it("fee-only Statement entries aren't visits or treatment time, and lost earnings use minutes", () => {
    const entries = [
      entry({ appointmentId: "v1", grossCollectedCents: 12000, netCollectedCents: 12000, treatmentMinutes: 60 }),
      entry({ appointmentId: "n", feeOnly: true, grossCollectedCents: 3000, netCollectedCents: 3000, treatmentMinutes: null }),
    ];
    const revenue = book(entries);
    const totals = sumEntries(entries);
    expect(totals).toMatchObject({ visits: 1, treatmentMinutes: 60, netCollectedCents: 15000 });
    const rev = revenueForPeriod(revenue, MARCH);
    const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue, expenses: [] });
    if (!rev.ok || !pnl.ok) throw new Error();
    const appointments = [appt("v1", { treatments: [{ mode: "thermo", modality: "Picoflash" }] }), appt("n", { status: "no_show", localDate: "2026-03-11", startsAt: T("14:00", "2026-03-11"), endsAt: T("14:30", "2026-03-11"), feeChargedCents: 3000 })];
    const p = buildProfitability({ period: MARCH, column: pnl.total, revenue: rev.totals, entries: rev.entries, expenses: [], currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments }, sinceFirstEquipment: () => null });
    expect(p.revenuePerTreatmentHour.value).toBe(12000);
    expect(p.byModality.value!.map((r) => [r.key, r.cents, r.visits])).toEqual([["thermolysis", 12000, 1], ["fees", 3000, 0]]);
    expect(p.cancellations.value).toMatchObject({ unrecoveredMinutes: 30, feesCollectedCents: 3000, feesMatch: true, lostEstimateCents: 30 * 200 - 3000 });
    const rows = drill({ kind: "income", ...MARCH, modality: "fees" }, { expenses: [], entries: rev.entries, income: [], categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments }, currency: "CAD", taxSeparated: false });
    expect(rows.map((r) => [r.title, r.cents])).toEqual([["Cancellation or no-show fee", 3000]]);
  });

  it("the Overview keeps fees out of the average visit and shows them as their own money-in line", () => {
    const revenue = book([
      entry({ appointmentId: "v1", grossCollectedCents: 12000, netCollectedCents: 12000, treatmentMinutes: 60 }),
      entry({ appointmentId: "n", feeOnly: true, grossCollectedCents: 3000, netCollectedCents: 3000, treatmentMinutes: null }),
    ]);
    const o = buildOverview({ currency: "CAD", period: MARCH, revenue, expenses: [], trendMonths: ["2026-03"] });
    if (!o.ok) throw new Error();
    expect(o.visits).toBe(1);
    expect(o.averageVisitCents).toBe(12000);
    expect(o.revenuePerTreatmentHourCents).toBe(12000);
    expect(o.income).toEqual([{ key: "hone_statements", label: "Electrolysis (Hone Statements)", cents: 12000 }, { key: "hone_fees", label: "Cancellation and no-show fees (Hone Statements)", cents: 3000 }]);
  });

  it("practitioners with the same display name stay separate", () => {
    const totals = sumEntries([entry({ practitionerId: "p1", practitioner: "Sam", netCollectedCents: 100, grossCollectedCents: 100 }), entry({ practitionerId: "p2", practitioner: "Sam", netCollectedCents: 200, grossCollectedCents: 200 })]);
    expect(totals.byPractitioner).toEqual([{ id: "p1", name: "Sam", netCollectedCents: 100 }, { id: "p2", name: "Sam", netCollectedCents: 200 }]);
  });
});

it("uses the same paid-visit minutes in both rankings and the headline", () => {
  const entries = [
    entry({ appointmentId: "paid", grossCollectedCents: 10000, netCollectedCents: 10000, treatmentMinutes: 60 }),
    entry({ appointmentId: "unpaid", treatmentMinutes: 60 }),
  ];
  const revenue = book(entries);
  const rev = revenueForPeriod(revenue, MARCH);
  const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue, expenses: [] });
  if (!rev.ok || !pnl.ok) throw new Error();
  const appointments = ["paid", "unpaid"].map((id) => appt(id, { treatments: [{ mode: "thermo", modality: "Picoflash" }] }));
  const p = buildProfitability({ period: MARCH, column: pnl.total, revenue: rev.totals, entries: rev.entries, expenses: [], currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments }, sinceFirstEquipment: () => null });
  expect(p.revenuePerTreatmentHour.value).toBe(10000);
  for (const ranking of [p.byModality, p.byPractitioner]) {
    expect(ranking.value).toEqual([expect.objectContaining({ cents: 10000, visits: 1, minutes: 60 })]);
  }
});

it("keeps whole-month totals without presenting partial entry rankings as complete", () => {
  const march = book([entry({ grossCollectedCents: 10000, netCollectedCents: 10000, treatmentMinutes: 60 })]);
  const revenue: RevenueBook = { ...march, months: [...march.months, {
    month: "2026-04", status: "month_only",
    totals: sumEntries([entry({ date: "2026-04-04", grossCollectedCents: 20000, netCollectedCents: 20000, treatmentMinutes: 90 })]),
  }] };
  const period = { start: MARCH.start, end: "2026-04-30" };
  const rev = revenueForPeriod(revenue, period);
  const pnl = buildProfitAndLoss({ currency: "CAD", period, revenue, expenses: [] });
  if (!rev.ok || !pnl.ok) throw new Error("Whole-month totals should remain available");
  expect(rev.totals.netCollectedCents).toBe(30000);
  expect(buildOverview({ currency: "CAD", period, revenue, expenses: [], trendMonths: [] })).toMatchObject({
    ok: true, byPractitioner: [], visits: null, averageVisitCents: null, revenuePerTreatmentHourCents: null,
    income: [{ key: "hone_statements", cents: 30000 }],
  });
  const p = buildProfitability({
    period, column: pnl.total, revenue: rev.totals, entries: rev.entries, entriesComplete: rev.entriesComplete,
    expenses: [], currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES,
    activity: { status: "available", appointments: [] }, sinceFirstEquipment: () => null,
  });
  for (const metric of [p.byModality, p.byPractitioner, p.revenuePerTreatmentHour, p.breakEven, p.cancellations]) {
    expect(metric.value).toBeNull();
    expect(metric.unavailable).toContain("payment details");
  }
  expect(revenueForPeriod(revenue, MARCH)).toMatchObject({ ok: true, entriesComplete: true });
});

it.each([null, 60])("retains unknown time in each paid ranking regardless of row order (%s first)", (first) => {
  const entries = [first, first === null ? 60 : null].map((treatmentMinutes, i) =>
    entry({ appointmentId: String(i), grossCollectedCents: 10000, netCollectedCents: 10000, treatmentMinutes }));
  entries.push(entry({ appointmentId: "2", practitionerId: "p-kim", practitioner: "Kim", grossCollectedCents: 3000, netCollectedCents: 3000, treatmentMinutes: 30 }));
  const revenue = book(entries);
  const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue, expenses: [] });
  if (!pnl.ok) throw new Error();
  const appointments = ["0", "1"].map((id) => appt(id, { treatments: [{ mode: "thermo", modality: "Picoflash" }] }));
  const p = buildProfitability({
    period: MARCH, column: pnl.total, revenue: sumEntries(entries), entries, expenses: [], currency: "CAD",
    categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments }, sinceFirstEquipment: () => null,
  });
  for (const ranking of [p.byModality, p.byPractitioner]) {
    expect(ranking.value).toMatchObject([{ cents: 20000, visits: 2, minutes: null }, { cents: 3000, visits: 1, minutes: 30 }]);
  }
});

it.each([5000, 10000, 15000])("reconciles net refunds of %i cents with positive spending", (refund) => {
  const item = (categoryKey: string, totalCents: number) => expense({ categoryKey, totalCents, taxCents: 0, incurredOn: "2026-03-02" });
  const result = buildOverview({ currency: "CAD", period: MARCH, revenue: book([]), expenses: [item("rent", 10000), item("ppe", -refund)], trendMonths: [] });
  if (!result.ok) throw new Error("Missing overview");
  expect(result.spending.map(x => x.cents)).toEqual([10000, -refund]);
  expect(result.spending.reduce((sum, x) => sum + x.cents, 0)).toBe(10000 - refund);
});

it("never silently drops a remaining or cleared split part", () => {
  const part = { categoryKey: "ppe", amount: "50", tax: "" };
  for (const lines of [[part], [part, { ...part, amount: "" }]]) {
    const result = validateExpense(form({ total: "150", tax: "0", categoryKey: "rent", lines }), "CAD", "2026-03-31");
    expect(result.ok ? null : result.errors.lines).toBeTruthy();
  }
});
