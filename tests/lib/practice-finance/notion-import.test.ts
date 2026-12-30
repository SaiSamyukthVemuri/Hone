import { describe, expect, it } from "vitest";

import { DEFAULT_CATEGORIES } from "@/lib/practice-finance/categories";
import { planImport } from "@/lib/practice-finance/notion-import";

const date = "2026-03-05";
const settings = {
  columns: { date: "Date", amount: "Amount", category: "Category", vendor: "Vendor", receipt: "Receipt" },
  categoryMap: {
    Supplies: { kind: "expense", key: "supplies" },
    Retail: { kind: "income", key: "retail" },
    Treatments: { kind: "income", key: "electrolysis" },
  },
  currency: "CAD",
  todayLocal: "2026-03-31",
  honeRevenueFrom: date,
  categories: [
    ...DEFAULT_CATEGORIES,
    { key: "old_sales", label: "Sales", kind: "income", mergedInto: "retail", archived: false, builtIn: false, consumable: false },
  ],
} as const;

describe("Books import duplicate warnings", () => {
  const cost = { Date: date, Amount: "12.50", Category: "Supplies", Vendor: "Store", Receipt: "order.pdf" };
  const vendor = { incurredOn: date, totalCents: 1250, vendor: " STORE ", receiptReference: null, categoryKey: "insurance", voidedAt: null };
  const receipt = { ...vendor, vendor: "Other", receiptReference: "order.pdf", categoryKey: "supplies" };

  it("uses the first saved vendor or receipt match, even for a repeated file row", () => {
    const reasons = (existingExpenses: Parameters<typeof planImport>[0]["existingExpenses"]) =>
      planImport({ ...settings, rows: [cost, cost], existingExpenses, existingIncome: [] }).rows.map((r) => r.reason);

    const byReceipt = "Already in your expenses (Supplies & Equipment).";
    const byVendor = "Already in your expenses (Insurance).";
    expect(reasons([vendor, receipt])).toEqual([byVendor, byVendor]);
    expect(reasons([receipt, vendor])).toEqual([byReceipt, byReceipt]);
    expect(reasons([
      { ...vendor, incurredOn: "2026-03-04" },
      { ...receipt, voidedAt: date },
      { ...vendor, totalCents: -1250 },
      { ...receipt, receiptReference: "ORDER.pdf" },
    ])).toEqual([null, "Repeats an earlier row in this file."]);
  });

  it("matches the signed bank amount and keeps the original refund", () => {
    const plan = planImport({
      ...settings, rows: [{ ...cost, Amount: "-USD 10.00" }], bankAmounts: { 2: "12.50" },
      existingExpenses: [vendor, { ...receipt, totalCents: -1250 }], existingIncome: [],
    });
    expect(plan.rows[0]).toMatchObject({
      status: "duplicate", reason: "Already in your expenses (Supplies & Equipment).",
      original: { currency: "USD", cents: -1000 }, expense: { refund: true, total: "12.50" },
    });
    expect(plan.totals.duplicate).toEqual({ count: 1, cents: -1250 });
  });

  it("resolves merged income categories after checking date, voids, sign and Hone coverage", () => {
    const sale = { Date: date, Amount: "12.50", Category: "Retail" };
    const saved = { receivedOn: date, amountCents: 1250, categoryKey: "retail", voidedAt: null };
    const plan = planImport({
      ...settings,
      rows: [sale, sale, { ...sale, Amount: "-12.50" }, { ...sale, Category: "Treatments" }],
      existingExpenses: [vendor],
      existingIncome: [
        { ...saved, receivedOn: "2026-03-04" },
        { ...saved, voidedAt: date },
        { ...saved, categoryKey: "electrolysis" },
        { ...saved, amountCents: -1250, categoryKey: "old_sales" },
      ],
    });
    expect(plan.rows.map((r) => r.status)).toEqual(["ready", "duplicate", "duplicate", "covered_by_hone"]);
    expect(plan.rows[1]?.reason).toBe("Repeats an earlier row in this file.");
    expect(plan.rows[2]?.reason).toBe("Already in your income.");
    expect(plan.totals.duplicate).toEqual({ count: 2, cents: 0 });
  });
});
