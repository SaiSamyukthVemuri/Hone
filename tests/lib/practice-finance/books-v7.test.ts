import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { budgetStatus, budgetView, monthlyLimits } from "@/lib/practice-finance/budgets";
import { archiveCategory, categorySetProblem, createCategory, DEFAULT_EXPENSE_CATEGORIES, isCategoryKey, mergeCategory, moveCategory, pickableCategories, renameCategory, resolveCategory } from "@/lib/practice-finance/categories";
import { drill } from "@/lib/practice-finance/drill";
import { expenseParts, validateExpense, type ExpenseFormInput } from "@/lib/practice-finance/expense";
import { validateIncome, type ExternalIncome } from "@/lib/practice-finance/income";
import { guessCategoryMap, guessColumns, planImport, sourceCategories, type CategoryMap } from "@/lib/practice-finance/notion-import";
import { buildOverview } from "@/lib/practice-finance/overview";
import { buildProfitability, modalityOf, type AppointmentFact } from "@/lib/practice-finance/profitability";
import { buildProfitAndLoss, spendingCents, type PnlColumn } from "@/lib/practice-finance/profit-and-loss";
import { revenueForPeriod, sumEntries, type RevenueBook, type RevenueEntry } from "@/lib/practice-finance/revenue";
import { parseCsv } from "@/lib/vendor/freshbos/csv";

import { expense } from "./fixtures";

const MARCH = { start: "2026-03-01", end: "2026-03-31" };
const book = (entries: RevenueEntry[], months = ["2026-02", "2026-03", "2026-04"]): RevenueBook => ({ entries, months: months.map((month) => ({ month, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(month))) })) });
const entry = (over: Partial<RevenueEntry>): RevenueEntry => ({ date: "2026-03-10", practitioner: "Avery", grossCollectedCents: 0, refundsCents: 0, netCollectedCents: 0, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 0, taxCollectedCents: null, ...over });
const form = (over: Partial<ExpenseFormInput>): ExpenseFormInput => ({ incurredOn: "2026-03-05", vendor: "Medline", categoryKey: "ppe", total: "113.00", tax: "13.00", taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "", ...over });

describe("Chloe's categories and studio-managed categories", () => {
  it("starts with Chloe's 13 Notion categories in her order, then the electrolysis ones", () => {
    expect(DEFAULT_EXPENSE_CATEGORIES.slice(0, 13).map((c) => c.label)).toEqual(["Insurance", "Networking", "Rent and Deposits", "Client Refreshments", "Membership Dues", "Studio Decor", "Uniforms", "Supplies & Equipment", "Platform Fees", "Marketing & Ads", "Travel & Meals", "Administration", "Software subscriptions"]);
    expect(resolveCategory("machines").kind).toBe("equipment");
    expect(resolveCategory("deposits").kind).toBe("deposit");
    expect(DEFAULT_EXPENSE_CATEGORIES.filter((c) => c.consumable).map((c) => c.key)).toEqual(["probes", "disposables", "ppe", "sterilization"]);
  });

  it("creates, renames, reorders, archives and restores without losing history", () => {
    const made = createCategory(DEFAULT_EXPENSE_CATEGORIES, "  Magnifier   lamps ", "equipment");
    if (!made.ok) throw new Error(made.message);
    expect(made.key).toBe("custom_magnifier_lamps");
    expect(createCategory(made.set, "magnifier lamps", "operating")).toEqual({ ok: false, message: expect.stringContaining("already exists") });
    expect(createCategory(made.set, "=SUM(A1)", "operating").ok).toBe(false);
    const renamed = renameCategory(made.set, "custom_magnifier_lamps", "Lamps");
    if (!renamed.ok) throw new Error();
    const moved = moveCategory(renamed.set, "custom_magnifier_lamps", -1);
    if (!moved.ok) throw new Error();
    expect(moved.set.findIndex((c) => c.key === "custom_magnifier_lamps")).toBe(moved.set.length - 2);
    const archived = archiveCategory(moved.set, "custom_magnifier_lamps", true);
    if (!archived.ok) throw new Error();
    expect(isCategoryKey("custom_magnifier_lamps", archived.set)).toBe(false);
    expect(pickableCategories(archived.set).some((c) => c.key === "custom_magnifier_lamps")).toBe(false);
    expect(resolveCategory("custom_magnifier_lamps", archived.set).label).toBe("Lamps");
    const restored = archiveCategory(archived.set, "custom_magnifier_lamps", false);
    expect(restored.ok && isCategoryKey("custom_magnifier_lamps", restored.set)).toBe(true);
    expect(archiveCategory(DEFAULT_EXPENSE_CATEGORIES, "processing_fees", true).ok).toBe(false);
  });

  it("merges only like with like, and reports merged history under the target", () => {
    expect(mergeCategory(DEFAULT_EXPENSE_CATEGORIES, "machines", "supplies")).toEqual({ ok: false, message: expect.stringContaining("same kind") });
    const merged = mergeCategory(DEFAULT_EXPENSE_CATEGORIES, "travel", "admin");
    if (!merged.ok) throw new Error();
    const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue: book([]), expenses: [expense({ incurredOn: "2026-03-04", categoryKey: "travel", totalCents: 5000, taxCents: 0, taxRecoverable: false })], categories: merged.set });
    if (!pnl.ok) throw new Error();
    expect(pnl.total.operating).toEqual([{ key: "admin", label: "Administration", cents: 5000 }]);
    expect(categorySetProblem(merged.set.filter((c) => c.key !== "networking"), merged.set)).toMatch(/not deleted/);
    expect(categorySetProblem(merged.set.map((c) => (c.key === "rent" ? { ...c, kind: "equipment" as const } : c)), merged.set)).toMatch(/keeps its accounting group/);
    expect(categorySetProblem(merged.set.map((c) => (c.key === "travel" ? { ...c, mergedInto: null } : c)), merged.set)).toMatch(/can't be undone/);
    expect(categorySetProblem(merged.set, DEFAULT_EXPENSE_CATEGORIES)).toBeNull();
  });
});

describe("split receipts, deposits and equipment", () => {
  it("accepts parts that add up to the receipt and refuses parts that don't", () => {
    const ok = validateExpense(form({ lines: [{ categoryKey: "ppe", amount: "56.50", tax: "6.50" }, { categoryKey: "sterilization", amount: "56.50", tax: "6.50" }] }), "CAD", "2026-12-18");
    expect(ok.ok && ok.draft.lines).toEqual([{ categoryKey: "ppe", amountCents: 5650, taxCents: 650 }, { categoryKey: "sterilization", amountCents: 5650, taxCents: 650 }]);
    const short = validateExpense(form({ lines: [{ categoryKey: "ppe", amount: "50.00", tax: "6.50" }, { categoryKey: "sterilization", amount: "56.50", tax: "6.50" }] }), "CAD", "2026-12-18");
    expect(!short.ok && short.errors.lines).toMatch(/add up to 106.50, not the total of 113.00/);
    const taxBad = validateExpense(form({ lines: [{ categoryKey: "ppe", amount: "6.50", tax: "6.50" }, { categoryKey: "sterilization", amount: "106.50", tax: "6.50" }] }), "CAD", "2026-12-18");
    expect(!taxBad.ok && taxBad.lineErrors?.[0]).toMatch(/less than/);
  });

  it("splits cost and recoverable tax by part, always adding back to the cent", () => {
    const e = expense({ totalCents: 11300, taxCents: 1300, taxRecoverable: true, businessUsePercent: 60, lines: [{ categoryKey: "ppe", amountCents: 5650, taxCents: 650 }, { categoryKey: "sterilization", amountCents: 5650, taxCents: 650 }] });
    expect(expenseParts(e).map((p) => [p.categoryKey, p.costCents, p.recoverableTaxCents])).toEqual([["ppe", 3000, 390], ["sterilization", 3000, 390]]);
    const odd = expense({ totalCents: 10000, taxCents: 0, taxRecoverable: false, businessUsePercent: 50, lines: [{ categoryKey: "ppe", amountCents: 3333, taxCents: 0 }, { categoryKey: "probes", amountCents: 3333, taxCents: 0 }, { categoryKey: "rent", amountCents: 3334, taxCents: 0 }] });
    expect(expenseParts(odd).map((p) => p.costCents)).toEqual([1667, 1666, 1667]);
  });

  it("keeps deposits and equipment out of operating costs", () => {
    const pnl = buildProfitAndLoss({
      currency: "CAD", period: MARCH, revenue: book([]),
      expenses: [
        expense({ incurredOn: "2026-03-01", categoryKey: "deposits", totalCents: 370000, taxCents: 0, taxRecoverable: false }),
        expense({ incurredOn: "2026-03-02", categoryKey: "machines", totalCents: 559350, taxCents: 64350, taxRecoverable: true }),
        expense({ incurredOn: "2026-03-03", categoryKey: "rent", totalCents: 209050, taxCents: 24050, taxRecoverable: true }),
      ],
    });
    if (!pnl.ok) throw new Error();
    expect(pnl.total.depositsCents).toBe(370000);
    expect(pnl.total.equipmentCents).toBe(495000);
    expect(pnl.total.operatingTotalCents).toBe(185000);
    expect(pnl.total.taxPaidOnPurchasesCents).toBe(64350 + 24050);
  });
});

describe("income outside Hone never double counts Statements", () => {
  it("refuses treatment income Hone already records and allows retail and pre-Hone income", () => {
    const v = (categoryKey: string, receivedOn: string) => validateIncome({ receivedOn, categoryKey, amount: "100.00", tax: "11.50", description: "" }, "CAD", "2026-12-18", "2025-03-01");
    expect(!v("electrolysis", "2025-03-01").ok).toBe(true);
    expect(v("electrolysis", "2025-02-28").ok).toBe(true);
    expect(v("retail", "2026-06-01").ok).toBe(true);
    expect(v("gift_cards", "2026-06-01").ok).toBe(false);
  });

  it("adds external income beside Statement revenue, with tax only when both are recorded", () => {
    const visits = [entry({ grossCollectedCents: 11300, netCollectedCents: 11300, treatmentMinutes: 60, taxCollectedCents: 1300 })];
    const retail: ExternalIncome = { id: "i1", receivedOn: "2026-03-15", categoryKey: "retail", amountCents: 5650, taxCents: 650, currency: "CAD", description: null, importBatchId: null, voidedAt: null };
    const unpaid = entry({ grossCollectedCents: 0, netCollectedCents: 0, waivedCents: 0, treatmentMinutes: 45, taxCollectedCents: 0 });
    const view = buildOverview({ currency: "CAD", period: MARCH, revenue: book([...visits, unpaid]), expenses: [], income: [retail], trendMonths: [] });
    if (!view.ok) throw new Error();
    expect(view.income.reduce((sum, item) => sum + item.cents, 0)).toEqual(15000);
    expect(view.revenuePerTreatmentHourCents).toEqual(10000);
    expect(view.byPractitioner.map(p => p.cents)).toEqual([10000]);
    const incomplete = buildOverview({ currency: "CAD", period: MARCH, revenue: book([...visits, entry({ taxCollectedCents: null })]), expenses: [], trendMonths: [] });
    if (!incomplete.ok) throw new Error();
    expect(incomplete.byPractitioner.map(p => p.cents)).toEqual([11300]);
    const mixed = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-02-01", end: MARCH.end }, revenue: book([...visits, entry({ date: "2026-02-12", grossCollectedCents: 11300, netCollectedCents: 11300, taxCollectedCents: null })]), expenses: [], income: [retail] });
    if (!mixed.ok) throw new Error();
    const trend = buildOverview({ currency: "CAD", period: { start: "2026-02-01", end: MARCH.end }, revenue: book([...visits, entry({ date: "2026-02-12", taxCollectedCents: null })]), expenses: [], trendMonths: ["2026-02", "2026-03"] });
    if (!trend.ok) throw new Error();
    expect(trend.trend.map(t => t.taxSeparated)).toEqual([false, true]);
    expect(trend.trend[1]?.revenueCents).toBe(10000);
    expect(mixed.columns.map(c => c.taxCollectedCents)).toEqual([null, null]);
    expect(mixed.columns.reduce((sum,c) => sum + c.netRevenueCents, 0)).toEqual(mixed.total.netRevenueCents);
    const usd: ExternalIncome = { ...retail, id: "i2", currency: "USD", amountCents: 99999 };
    const rent = expense({ incurredOn: "2026-03-01", categoryKey: "rent", totalCents: 100000, taxCents: 0, taxRecoverable: false });
    const known = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue: book(visits), expenses: [rent], income: [retail, usd] });
    if (!known.ok) throw new Error();
    expect([known.total.statementNetCents, known.total.externalIncomeCents, known.total.taxCollectedCents, known.total.netRevenueCents, known.total.bottomLineCents]).toEqual([11300, 5650, 1950, 15000, -85000]);
    expect(known.total.bottomLineKind).toBe("estimated_operating_profit");
    const unknown = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue: book([{ ...visits[0]!, taxCollectedCents: null }]), expenses: [rent], income: [retail] });
    if (!unknown.ok) throw new Error();
    expect([unknown.total.taxCollectedCents, unknown.total.netRevenueCents, unknown.total.bottomLineKind]).toEqual([null, 16950, "cash_surplus_tax_inclusive"]);
  });
});

describe("budgets and revenue target", () => {
  it("turns yellow at 80% and red only when spending goes past the limit", () => {
    expect([budgetStatus(7999, 10000), budgetStatus(8000, 10000), budgetStatus(10000, 10000), budgetStatus(10001, 10000)]).toEqual(["on_track", "near_limit", "near_limit", "over"]);
  });

  it("compares whole months only, scales limits by months, and follows merges", () => {
    const merged = mergeCategory(DEFAULT_EXPENSE_CATEGORIES, "travel", "admin");
    if (!merged.ok) throw new Error();
    const q1 = { start: "2026-02-01", end: "2026-03-31" };
    const pnl = buildProfitAndLoss({ currency: "CAD", period: q1, revenue: book([entry({ grossCollectedCents: 50000, netCollectedCents: 50000 })]), categories: merged.set, expenses: [expense({ incurredOn: "2026-02-10", categoryKey: "travel", totalCents: 9000, taxCents: 0, taxRecoverable: false }), expense({ incurredOn: "2026-03-10", categoryKey: "admin", totalCents: 3000, taxCents: 0, taxRecoverable: false })] });
    if (!pnl.ok) throw new Error();
    expect([...monthlyLimits({ monthly: [{ categoryKey: "travel", cents: 5000 }, { categoryKey: "admin", cents: 3000 }], revenueTargetMonthlyCents: null }, merged.set)]).toEqual([["admin", 8000]]);
    const v = budgetView({ monthly: [{ categoryKey: "travel", cents: 5000 }], revenueTargetMonthlyCents: 30000 }, pnl.total, q1, merged.set);
    expect(v).toEqual({ ok: true, months: 2, rows: [{ categoryKey: "admin", label: "Administration", limitCents: 10000, spentCents: 12000, status: "over", shareBp: 12000 }], target: { targetCents: 60000, actualCents: 50000, shareBp: 8333, met: false } });
    expect(budgetView({ monthly: [], revenueTargetMonthlyCents: null }, pnl.total, { start: "2026-03-05", end: "2026-03-31" }, merged.set)).toEqual({ ok: false, reason: "partial_month" });
  });
});

describe("electrolysis profitability, with figures worked out by hand", () => {
  const visits = [
    entry({ appointmentId: "v1", date: "2026-03-02", grossCollectedCents: 10000, netCollectedCents: 10000, treatmentMinutes: 60 }),
    entry({ appointmentId: "v2", date: "2026-03-03", grossCollectedCents: 8000, netCollectedCents: 8000, treatmentMinutes: 45 }),
    entry({ appointmentId: "v3", date: "2026-03-04", practitioner: "Jordan", grossCollectedCents: 6000, netCollectedCents: 6000, treatmentMinutes: 30 }),
    entry({ appointmentId: "v4", date: "2026-03-05", practitioner: "Jordan", grossCollectedCents: 4000, refundsCents: 1000, netCollectedCents: 3000, treatmentMinutes: 30 }),
  ];
  const appt = (id: string, over: Partial<AppointmentFact>): AppointmentFact => ({ id, localDate: "2026-03-02", status: "completed", practitioner: "Avery", startsAt: "2026-03-02T14:00:00Z", endsAt: "2026-03-02T15:00:00Z", createdAt: "2026-02-20T00:00:00Z", cancelledAt: null, treatments: [], feeChargedCents: 0, ...over, practitionerId: over.practitionerId ?? `p-${over.practitioner ?? "Avery"}` });
  const appointments = [
    appt("v1", { treatments: [{ mode: "thermo", modality: "Picoflash" }] }),
    appt("v2", { treatments: [{ mode: "thermo", modality: "Multiplex" }] }),
    appt("v3", { practitioner: "Jordan", treatments: [{ mode: "thermo", modality: "Picoflash" }, { mode: "blend", modality: "Omniblend" }] }),
    appt("v4", { practitioner: "Jordan", treatments: [{ mode: "blend", modality: "Picoblend" }] }),
    appt("a", { localDate: "2026-03-05", status: "no_show", startsAt: "2026-03-05T14:00:00Z", endsAt: "2026-03-05T15:00:00Z", feeChargedCents: 2500 }),
    appt("b", { localDate: "2026-03-06", status: "cancelled", startsAt: "2026-03-06T14:00:00Z", endsAt: "2026-03-06T14:30:00Z", cancelledAt: "2026-03-05T20:00:00Z" }),
    appt("c", { localDate: "2026-03-06", startsAt: "2026-03-06T14:00:00Z", endsAt: "2026-03-06T14:45:00Z", createdAt: "2026-03-05T21:00:00Z" }),
    appt("d", { localDate: "2026-03-10", practitioner: "Jordan", status: "cancelled", startsAt: "2026-03-10T14:00:00Z", endsAt: "2026-03-10T14:30:00Z", cancelledAt: "2026-03-05T14:00:00Z" }),
    appt("e", { localDate: "2026-03-12", practitioner: "Jordan", status: "cancelled", startsAt: "2026-03-12T14:00:00Z", endsAt: "2026-03-12T14:30:00Z", cancelledAt: "2026-03-12T04:00:00Z" }),
    appt("f", { localDate: "2026-03-12", practitioner: "Jordan", startsAt: "2026-03-12T14:00:00Z", endsAt: "2026-03-12T14:30:00Z", createdAt: "2026-03-01T00:00:00Z" }),
  ];
  const expenses = [
    expense({ incurredOn: "2026-03-01", categoryKey: "probes", totalCents: 2000, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-03-01", categoryKey: "ppe", totalCents: 1000, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-03-01", categoryKey: "rent", totalCents: 10000, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-03-01", categoryKey: "insurance", totalCents: 500, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-03-31", categoryKey: "processing_fees", totalCents: 800, taxCents: 0, taxRecoverable: false }),
    expense({ incurredOn: "2026-02-01", categoryKey: "machines", totalCents: 50000, taxCents: 0, taxRecoverable: false, description: "Apilus xCell Pur" }),
  ];
  const revenue = book(visits);
  const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue, expenses });
  const rev = revenueForPeriod(revenue, MARCH);
  if (!pnl.ok || !rev.ok) throw new Error("fixture");
  const since = { ...pnl.total, netRevenueCents: 40000, bottomLineCents: 21000 } as PnlColumn;
  const p = buildProfitability({ period: MARCH, column: pnl.total, revenue: rev.totals, entries: rev.entries, expenses, currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments }, sinceFirstEquipment: () => since });

  it("distinguishes missing equipment revenue from zero revenue", () => {
    const reserve = (history: typeof since | null) => buildProfitability({ period: MARCH, column: pnl.total, revenue: rev.totals, entries: rev.entries, expenses, currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments }, sinceFirstEquipment: () => history }).equipment.value?.reserveCents;
    expect(reserve(null)).toBeNull();
    expect(reserve({ ...since, netRevenueCents: 0 })).toBe(0);
  });

  it("hourly figures: 27,000 net over 165 minutes and a 12,700 surplus", () => {
    expect(pnl.total.bottomLineCents).toBe(12700);
    expect(p.revenuePerTreatmentHour).toMatchObject({ value: 9818, basis: "actual" });
    expect(p.profitPerBillableHour).toMatchObject({ value: 4618, basis: "actual" });
    expect(p.taxSeparated).toBe(false);
  });

  it("consumables are purchases per visit and labelled an estimate", () => {
    expect(p.consumablesPerAppointment).toMatchObject({ value: 750, basis: "estimate" });
    expect(p.consumablesPerAppointment.explain).toMatch(/not what was actually used/);
  });

  it("modality counts each visit once, keeps MultiPlex inside Thermolysis, and adds back to net revenue", () => {
    const rows = p.byModality.value!;
    expect(rows.map((r) => [r.key, r.cents, r.visits, r.minutes, r.multiplexCents ?? 0])).toEqual([["thermolysis", 18000, 2, 105, 8000], ["mixed", 6000, 1, 30, 0], ["blend", 3000, 1, 30, 0]]);
    expect(rows.reduce((a, r) => a + r.cents, 0)).toBe(pnl.total.statementNetCents);
    expect(modalityOf(undefined).key).toBe("not_recorded");
    expect(p.byPractitioner.value!.map((r) => [r.label, r.cents])).toEqual([["Avery", 18000], ["Jordan", 9000]]);
  });

  it("break-even: 10,500 fixed over 5,800 per visit is 2 visits", () => {
    expect(p.breakEven).toMatchObject({ basis: "estimate", value: { visitsNeeded: 2, visitsActual: 4, fixedCents: 10500, contributionPerVisitCents: 5800, months: 1 } });
  });

  it("equipment: purchases are actual, the set-aside is a what-if, never a return", () => {
    expect(p.equipment.value).toMatchObject({ purchasesCents: 50000, firstDate: "2026-02-01", surplusSinceFirstCents: 21000, reserveCents: 2000, reservePercent: 5 });
    expect(p.equipment.basis).toBe("assumption");
    expect(p.equipment.explain).toMatch(/not what the machine itself earned/);
  });

  it("cancellations: late ones and no-shows only, refills need a later booking, a fee missing from Statements is flagged", () => {
    expect(p.cancellations.value).toEqual({
      noShows: 1, lateCancels: 2, earlyCancels: 1, refilled: 1, partlyRefilled: 0, unfilled: 2, bookedMinutes: 120, recoveredMinutes: 30, unrecoveredMinutes: 90,
      feesCollectedCents: 0, feesOnCountedCents: 0, feesChargedCents: 2500, feesSource: "statements", feesMatch: false, lostEstimateCents: 12655,
    });
  });

  it("with tax recorded, hourly figures exclude the tax", () => {
    const taxed = book(visits.map((v) => ({ ...v, taxCollectedCents: Math.round(v.netCollectedCents * 13 / 113) })));
    const r2 = revenueForPeriod(taxed, MARCH);
    const pnl2 = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue: taxed, expenses });
    if (!r2.ok || !pnl2.ok) throw new Error();
    const p2 = buildProfitability({ period: MARCH, column: pnl2.total, revenue: r2.totals, entries: r2.entries, expenses, currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "unavailable", reason: "x" }, sinceFirstEquipment: () => null });
    const taxTotal = r2.totals.taxCollectedCents!;
    expect(p2.revenuePerTreatmentHour.value).toBe(Math.round(((27000 - taxTotal) * 60) / 165));
    expect(p2.byModality.value).toBeNull();
    expect(p2.cancellations.unavailable).toBe("x");
  });
});

describe("drill-down adds up to the figure it opens", () => {
  it("spending, a category and Hone income each match their totals", () => {
    const revenue = book([entry({ appointmentId: "v1", grossCollectedCents: 10000, netCollectedCents: 9000, refundsCents: 1000, treatmentMinutes: 60 })]);
    const expenses = [
      expense({ incurredOn: "2026-03-04", categoryKey: "ppe", totalCents: 11300, taxCents: 1300, taxRecoverable: true, lines: [{ categoryKey: "ppe", amountCents: 5650, taxCents: 650 }, { categoryKey: "sterilization", amountCents: 5650, taxCents: 650 }] }),
      expense({ incurredOn: "2026-03-05", categoryKey: "rent", totalCents: 50000, taxCents: 0, taxRecoverable: false }),
      expense({ incurredOn: "2026-03-06", categoryKey: "machines", totalCents: 90000, taxCents: 0, taxRecoverable: false }),
    ];
    const pnl = buildProfitAndLoss({ currency: "CAD", period: MARCH, revenue, expenses });
    if (!pnl.ok) throw new Error();
    const ctx = { expenses, entries: revenue.entries, income: [], categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "unavailable" as const, reason: "" }, currency: "CAD", taxSeparated: false };
    const sum = (rows: Array<{ cents: number }>) => rows.reduce((a, r) => a + r.cents, 0);
    expect(sum(drill({ kind: "spending", ...MARCH }, ctx))).toBe(spendingCents(pnl.total));
    expect(sum(drill({ kind: "spending", ...MARCH, categoryKey: "sterilization" }, ctx))).toBe(pnl.total.operating.find((l) => l.key === "sterilization")!.cents);
    expect(sum(drill({ kind: "income", ...MARCH, source: "hone" }, ctx))).toBe(pnl.total.statementNetCents);
    const retail: ExternalIncome = { id: "retail", receivedOn: MARCH.start, categoryKey: "retail", amountCents: 11300, taxCents: 1300, currency: "CAD", description: null, importBatchId: null, voidedAt: null };
    const data = { ...ctx, income: [retail, { ...retail, id: "second", categoryKey: "electrolysis" }], taxSeparated: true };
    const query = { kind: "income", ...MARCH, source: "external", categoryKey: "retail" } as const;
    expect(sum(drill(query, data))).toBe(10000);
    expect(sum(drill({ ...query, taxSeparated: true }, { ...data, taxSeparated: false }))).toBe(10000);
    expect(sum(drill({ ...query, taxSeparated: false }, data))).toBe(11300);
    expect(sum(drill({ ...query, gross: true }, data))).toBe(11300);
    expect(sum(drill({ ...query, source: "hone", gross: true }, data))).toBe(10000);
  });
});

describe("overview compares with last year only on the same basis", () => {
  it("fills last-year trend values and a year-over-year change", () => {
    const revenue = book([entry({ date: "2025-03-10", grossCollectedCents: 8000, netCollectedCents: 8000 }), entry({ date: "2026-03-10", grossCollectedCents: 10000, netCollectedCents: 10000 })], ["2025-03", "2026-02", "2026-03"]);
    const o = buildOverview({ currency: "CAD", period: MARCH, revenue, expenses: [], trendMonths: ["2026-03"] });
    if (!o.ok) throw new Error();
    expect(o.revenueYoyBp).toBe(2500);
    expect(o.trend[0]).toMatchObject({ month: "2026-03", revenueCents: 10000, lastYearRevenueCents: 8000 });
  });
});

describe("Notion migration, from the synthetic Willow export", () => {
  const csv = readFileSync(path.join(__dirname, "fixtures/willow-notion-synthetic.csv"), "utf8");
  const rows = parseCsv(csv);
  const columns = guessColumns(Object.keys(rows[0]!));
  const categoryMap: CategoryMap = { ...guessCategoryMap(sourceCategories(rows, columns), DEFAULT_EXPENSE_CATEGORIES), "Refundable deposit": { kind: "expense", key: "deposits" } };
  const existing = [expense({ incurredOn: "2025-01-02", vendor: "Beauty Pro Insurance", categoryKey: "insurance", totalCents: 8500, taxCents: 0, taxRecoverable: false })];
  const plan = planImport({ rows, columns, categoryMap, currency: "CAD", todayLocal: "2026-12-18", honeRevenueFrom: "2025-03-01", categories: DEFAULT_EXPENSE_CATEGORIES, existingExpenses: existing, existingIncome: [] });

  it("finds the columns and maps Chloe's categories by name", () => {
    expect(columns).toMatchObject({ date: "Date", amount: "Amount", type: "Type", category: "Category", vendor: "Vendor", description: "Name", method: "Payment Method", receipt: "Receipt", tax: "HST", notes: "Notes" });
    expect(categoryMap["Supplies & Equipment"]).toEqual({ kind: "expense", key: "supplies" });
    expect(categoryMap.Electrolysis).toEqual({ kind: "income", key: "electrolysis" });
  });

  it("classifies every row and reconciles to the cent", () => {
    expect(plan.rows.map((r) => [r.line, r.status])).toEqual([[2, "ready"], [3, "ready"], [4, "ready"], [5, "duplicate"], [6, "ready"], [7, "ready"], [8, "duplicate"], [9, "ready"], [10, "ready"], [11, "covered_by_hone"], [12, "ready"], [13, "error"]]);
    expect(plan.totals).toEqual({ ready: { count: 8, cents: 1445888 }, duplicate: { count: 2, cents: 30070 }, covered_by_hone: { count: 1, cents: 940000 }, needs_bank_amount: { count: 0, cents: 0 }, skipped: { count: 0, cents: 0 }, error: { count: 1, cents: 1000 } });
    expect(plan.sourceCents).toBe(2416958);
    expect(plan.balanced).toBe(true);
  });

  it("keeps receipt references, maps deposits and payment methods, and never imports Hone's own treatment income", () => {
    const probes = plan.rows[0]!.expense!;
    expect([probes.incurredOn, probes.total, probes.tax, probes.paymentMethod, plan.rows[0]!.receiptReference]).toEqual(["2025-01-08", "215.70", "24.82", "card", "ballet-jan.pdf"]);
    expect(plan.rows[2]!.expense!.categoryKey).toBe("deposits");
    expect(plan.rows[7]!.income).toMatchObject({ categoryKey: "electrolysis", amount: "8120.00", receivedOn: "2025-01-31" });
    expect(plan.rows[9]!.reason).toMatch(/already record treatment payments from 2025-03-01/);
  });
});
