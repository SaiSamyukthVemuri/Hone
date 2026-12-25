import { describe, expect, it } from "vitest";

import { buildAccountantExport, paymentsCsv, type AccountantExportInput } from "@/lib/practice-finance/accountant-export";
import type { QuickbooksRow } from "@/lib/finance/quickbooks-export";
import { sumEntries, type RevenueEntry } from "@/lib/practice-finance/revenue";
import { findExpenseDuplicates } from "@/lib/practice-finance/duplicates";
import { previousPeriod, periodFor, sameLastYear } from "@/lib/practice-finance/period";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { checkReceiptUpload, disabledReceiptReader, fixtureReceiptReader, receiptStorageKey, reviewFromReceipt } from "@/lib/practice-finance/receipt-capture";
import { recurringDatesValid, finishNewSchedule, hasUnpostedExpenses, planRecurring, type RecurringExpense } from "@/lib/practice-finance/recurring";

import { expense } from "./fixtures";

const template: RecurringExpense = {
  id: "t1", studioId: "s1", frequency: "m", nextDate: "2026-01-31", anchorDay: 31, endDate: null, occurrences: 0, paused: false,
  template: { vendor: "Landlord", categoryKey: "rent", totalCents: 180000, taxCents: 0, taxRecoverable: false, businessUsePercent: 100, currency: "CAD", paymentMethod: "bank", notes: null },
};

describe("recurring expenses (Freshbos schedule)", () => {
  it("keeps the original receipt only on the first occurrence, including catch-up", () => {
    const t = { ...template, firstReceiptId: "receipt-1" };
    const plan = planRecurring(t, "2026-04-15");
    expect(plan.due.map(d => d.draft.receiptId)).toEqual(["receipt-1", null, null]);
    expect(planRecurring({ ...t, nextDate: plan.nextDate, occurrences: plan.occurrences }, "2026-05-01").due[0]?.draft.receiptId).toBeNull();
  });

  it("back-fills missed months, keeps the anchor day and clamps short months", () => {
    const p = planRecurring(template, "2026-04-15");
    expect(p.due.map((d) => d.draft.incurredOn)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
    expect(p.nextDate).toBe("2026-04-30");
    expect(p.occurrences).toBe(3);
  });
  it("gives each date a stable claim key, so re-planning yields the same keys (the database refuses repeats)", () => {
    const a = planRecurring(template, "2026-04-15").due.map((d) => d.claimKey);
    const b = planRecurring(template, "2026-04-15").due.map((d) => d.claimKey);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
  });
  it("stops at the end date, caps catch-up, and does nothing when paused or unreadable", () => {
    expect(planRecurring({ ...template, endDate: "2026-02-28" }, "2026-12-01").due).toHaveLength(2);
    expect(planRecurring({ ...template, nextDate: "2020-01-31" }, "2026-12-01", 24).due).toHaveLength(24);
    expect(planRecurring({ ...template, paused: true }, "2026-12-01").due).toHaveLength(0);
    expect(planRecurring({ ...template, frequency: "fortnightly-ish" }, "2026-12-01").due).toHaveLength(0);
  });
});

describe("receipt capture", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  it("checks the file by its bytes, not its name", () => {
    expect(checkReceiptUpload(png, "../../etc/passwd.png")).toMatchObject({ ok: true, mediaType: "image/png", extension: "png" });
    expect(checkReceiptUpload(new TextEncoder().encode("<script>"), "receipt.jpg")).toEqual({ ok: false, reason: "unsupported" });
    expect(checkReceiptUpload(new Uint8Array(0), "x.png")).toEqual({ ok: false, reason: "empty" });
  });
  it("stores under the studio's own prefix only", () => {
    expect(receiptStorageKey("s1", "r1", "png")).toBe("s1/r1.png");
  });
  it("is off by default and never sends the file anywhere", async () => {
    expect(await disabledReceiptReader.read({ bytes: png, mediaType: "image/png" })).toEqual({ status: "off" });
  });
  it("pre-fills a form for review, marks what was read, and never saves", async () => {
    const reader = fixtureReceiptReader({ k: { vendor: "  Sanis  Health ", date: "2026-11-03", total: "84,75", tax: "9.75", currency: "CAD" } }, () => "k");
    const r = await reader.read({ bytes: png, mediaType: "image/png" });
    expect(r.status).toBe("read");
    if (r.status !== "read") return;
    const base = { incurredOn: "2026-12-01", vendor: "", categoryKey: "disposables", total: "", tax: "", taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "" };
    const review = reviewFromReceipt(r.fields, "CAD", base);
    expect(review.form).toMatchObject({ vendor: "Sanis Health", incurredOn: "2026-11-03", total: "84.75", tax: "9.75" });
    expect(review.readFields).toEqual(["vendor", "incurredOn", "total", "tax"]);
  });
  it("refuses to carry over an amount in another currency", async () => {
    const review = reviewFromReceipt({ vendor: "Amazon", date: "2026-11-03", total: "50.00", tax: null, taxName: null, currency: "USD" }, "CAD", { incurredOn: "", vendor: "", categoryKey: "other", total: "", tax: "", taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "" });
    expect(review.form.total).toBe("");
    expect(review.warnings[0]).toMatch(/USD/);
  });
});

describe("duplicates (Freshbos detector)", () => {
  it("the same receipt file is always a duplicate", () => {
    const old = expense({ receiptSha256: "a".repeat(64), totalCents: 5000, incurredOn: "2026-01-01" });
    const hits = findExpenseDuplicates({ ...old, id: undefined, totalCents: 777, incurredOn: "2026-11-01" } as never, [old], { money: (n, c) => `${c}${n}`, date: (d) => d });
    expect(hits[0]?.score).toBe(100);
  });
  it("same amount, same vendor, same day is flagged; voided ones are not", () => {
    const old = expense();
    expect(findExpenseDuplicates({ ...old, id: undefined } as never, [old], { money: (n, c) => `${c}${n}`, date: (d) => d })).toHaveLength(1);
    expect(findExpenseDuplicates({ ...old, id: undefined } as never, [{ ...old, voidedAt: "x" }], { money: (n, c) => `${c}${n}`, date: (d) => d })).toHaveLength(0);
  });
});

describe("periods (Freshbos presets)", () => {
  it("last quarter, previous period and leap days", () => {
    expect(periodFor("last-quarter", "2026-02-10")).toEqual({ start: "2025-10-01", end: "2025-12-31" });
    expect(previousPeriod({ start: "2026-01-01", end: "2026-03-31" })).toEqual({ start: "2025-10-01", end: "2025-12-31" });
    expect(sameLastYear({ start: "2028-02-01", end: "2028-02-29" })).toEqual({ start: "2027-02-01", end: "2027-02-28" });
  });
});

describe("issue 2: the accountant export refuses to be silently incomplete", () => {
  const visits: RevenueEntry[] = [
    { date: "2026-11-03", practitioner: "Avery", grossCollectedCents: 12000, refundsCents: 0, netCollectedCents: 12000, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: null },
    { date: "2026-11-10", practitioner: "Avery", grossCollectedCents: 9000, refundsCents: 3000, netCollectedCents: 6000, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: null },
    { date: "2026-11-20", practitioner: "Avery", grossCollectedCents: 7500, refundsCents: 7500, netCollectedCents: 0, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: null },
  ];
  const revenue = { entries: visits, months: [{ month: "2026-11", status: "exact" as const, totals: sumEntries(visits) }] };
  const exp = [
    expense({ incurredOn: "2026-11-05", vendor: "=HYPERLINK(\"http://x\")", receiptId: "r1" }),
    expense({ incurredOn: "2026-11-12", categoryKey: "machines", totalCents: 452000, taxCents: 52000 }),
  ];
  const pnl = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-11-01", end: "2026-11-30" }, revenue, expenses: exp });
  if (!pnl.ok) throw new Error("refused");
  const row = (localDate: string, type: QuickbooksRow["type"], cents: number, method: QuickbooksRow["method"]): QuickbooksRow => ({ localDate, type, cents, clientName: "Jane Client", serviceName: "Electrolysis 30", method, reference: null });
  const payments = [row("2026-11-03", "Payment", 12000, "card"), row("2026-11-10", "Payment", 9000, "cash"), row("2026-11-10", "Refund", -3000, "cash"), row("2026-11-20", "Payment", 7500, "card"), row("2026-11-20", "Refund", -7500, "card")];
  const base: AccountantExportInput = { studioName: "Willow", currency: "CAD", taxLabel: "HST", pnl, expenses: exp, payments, receiptFiles: new Map([[exp[0]!.id, "receipts/a.jpg"]]), outstanding: { status: "not_available", reason: "Outstanding balances are not turned on for this studio yet." } };

  it("exports when payments match revenue to the cent and every receipt is present", () => {
    const r = buildAccountantExport(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.files.map((f) => f.name)).toEqual(["README.txt", "export-checks.csv", "summary.csv", "profit-and-loss.csv", "expenses.csv", "payments.csv", "income-outside-hone.csv", "tax-summary.csv"]);
    const text = (n: string) => r.files.find((f) => f.name === n)!.text;
    expect(text("export-checks.csv")).toMatch(/Outstanding balances,Not included,Outstanding balances are not turned on for this studio yet\./);
    expect(text("export-checks.csv")).toMatch(/Sales tax,Not separated/);
    expect(text("summary.csv")).toMatch(/Cash surplus, including any sales tax collected/);
    expect(text("summary.csv")).not.toMatch(/Estimated operating profit/);
    expect(text("payments.csv")).not.toMatch(/Jane/);
    expect(text("payments.csv")).toMatch(/cash/);
    expect(text("expenses.csv")).toMatch(/"'=HYPERLINK/);
    expect(text("expenses.csv")).toMatch(/Equipment/);
    expect(text("tax-summary.csv")).toMatch(/not recorded in Hone/);
  });
  it("refuses when payments are missing or don't match revenue", () => {
    const r = buildAccountantExport({ ...base, payments: payments.slice(1) });
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.problems[0]).toMatch(/don't match the revenue/);
    expect(buildAccountantExport({ ...base, payments: [] }).ok).toBe(false);
  });
  it("refuses when a receipt file couldn't be downloaded", () => {
    const r = buildAccountantExport({ ...base, receiptFiles: new Map() });
    expect(!r.ok && r.problems).toEqual(["1 receipt file couldn't be included."]);
  });
  it("refuses while a payment is still settling", () => {
    const unsettled = { entries: [{ ...visits[0]!, unresolvedCount: 1 }, ...visits.slice(1)], months: revenue.months };
    const p2 = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-11-01", end: "2026-11-30" }, revenue: { ...unsettled, months: [{ month: "2026-11", status: "exact" as const, totals: sumEntries(unsettled.entries) }] }, expenses: exp });
    if (!p2.ok) throw new Error("refused");
    expect(buildAccountantExport({ ...base, pnl: p2 }).ok).toBe(false);
  });
  it("labels operating profit only when tax was recorded on every payment", () => {
    const taxed = visits.map((v) => ({ ...v, taxCollectedCents: 0 }));
    const p3 = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-11-01", end: "2026-11-30" }, revenue: { entries: taxed, months: [{ month: "2026-11", status: "exact" as const, totals: sumEntries(taxed) }] }, expenses: exp });
    if (!p3.ok) throw new Error("refused");
    const r = buildAccountantExport({ ...base, pnl: p3 });
    expect(r.ok && r.files.find((f) => f.name === "summary.csv")!.text).toMatch(/Estimated operating profit/);
  });
  it("Hone's fee: no total while what was returned is unknown for a payment, and the file says why", () => {
    const withFee = (returnedCents: number | null) => buildAccountantExport({ ...base, payments: [{ ...payments[0]!, platformFee: { cents: 60, returnedCents: 10, returnedForDisputesCents: 0 } }, payments[1]!, payments[2]!, { ...payments[3]!, platformFee: { cents: 38, returnedCents, returnedForDisputesCents: returnedCents } }, payments[4]!] });
    const text = (r: ReturnType<typeof withFee>, n: string) => (r.ok ? r.files.find((f) => f.name === n)!.text : r.problems.join());
    expect(text(withFee(0), "summary.csv")).toMatch(/not taken off above\)"?,0\.88/);
    expect(text(withFee(null), "summary.csv")).toMatch(/not taken off above\)"?,not known for every payment/);
    expect(text(withFee(null), "export-checks.csv")).toMatch(/not known yet for 1 payment: that cell is blank and there is no total/);
  });
  it("lists balances still owed in their own currency and says which ones use the current price", () => {
    const r = buildAccountantExport({ ...base, outstanding: { status: "included", unverifiedVisits: 1, rows: [
      { visitDate: "2026-10-01", balanceCents: 8000, currency: "cad", ageDays: 45, atCurrentPrice: false, totalCents: 8000, partPaid: null },
      { visitDate: "2026-11-02", balanceCents: 10050, currency: "cad", ageDays: 13, atCurrentPrice: true, totalCents: 10050, partPaid: null },
      { visitDate: "2026-11-03", balanceCents: 6300, currency: "cad", ageDays: 12, atCurrentPrice: false, serviceCents: 10000, taxCents: 1300, settledCents: 5000, totalCents: 11300, partPaid: { totalCents: 11300, paidCents: 5000, owedCents: 6300, waivedCents: 0, returnedCents: 0, unconfirmedCents: 0 } },
    ] } });
    if (!r.ok) throw new Error("refused");
    const text = (n: string) => r.files.find((f) => f.name === n)!.text;
    expect(text("outstanding.csv").trim().split(/\r?\n/)).toEqual([
      "Visit date,Balance,Currency,Days outstanding,Based on,Service before tax,Recorded tax,Already settled,Total,Paid,Status",
      "2026-10-01,80.00,CAD,45,Recorded fee,,,,80.00,0.00,Not paid",
      "2026-11-02,100.50,CAD,13,Price on the export date,,,,100.50,0.00,Not paid",
      "2026-11-03,63.00,CAD,12,Recorded fee,100.00,13.00,50.00,113.00,50.00,Part paid",
    ]);
    expect(text("export-checks.csv")).toMatch(/Outstanding balances,Included,3 balances; 1 finished visit left out because the amount owed isn't confirmed/);
  });
  it("payments leave out client names", () => {
    expect(paymentsCsv(payments, "cad")).not.toMatch(/Jane/);
  });
});

it("withholds partial weekly totals across catch-up batches without repeated dates", () => {
  let t: RecurringExpense = { ...template, frequency: "w", nextDate: "2026-01-01", anchorDay: 1 };
  const today = "2026-12-20";
  const dates = new Set<string>();
  const foreign = { ...t, template: { ...t.template, currency: "USD" } };
  expect(hasUnpostedExpenses([foreign], today, "CAD")).toBe(false);
  expect(hasUnpostedExpenses([foreign], today, "USD")).toBe(true);
  expect(hasUnpostedExpenses([foreign], today)).toBe(true);
  for (const count of [24, 24, 3]) {
    expect(hasUnpostedExpenses([t], today)).toBe(true);
    const plan = planRecurring(t, today);
    expect(plan.due).toHaveLength(count);
    for (const due of plan.due) dates.add(due.claimKey);
    t = { ...t, nextDate: plan.nextDate, occurrences: plan.occurrences };
  }
  expect(dates.size).toBe(51);
  expect(hasUnpostedExpenses([t], today)).toBe(false);
  expect(hasUnpostedExpenses([{ ...t, paused: true, nextDate: "2026-01-01" }], today)).toBe(false);
});

it("returns the persisted schedule only after every due entry and holds a stalled or excessive backlog", async () => {
  let t: RecurringExpense = { ...template, frequency: "w", nextDate: "2026-05-28", anchorDay: 28 };
  const today = "2026-12-20";
  const ids = new Set<string>();
  const post = async () => {
    const batch = planRecurring(t, today);
    for (const due of batch.due) ids.add(due.claimKey);
    t = { ...t, nextDate: batch.nextDate, occurrences: batch.occurrences };
  };
  const read = async () => [t];
  expect(await finishNewSchedule(t.id, today, async () => {}, read)).toBeNull();
  expect(await finishNewSchedule(t.id, today, post, read)).toMatchObject({ occurrences: 30 });
  expect(ids.size).toBe(30);
  t = { ...t, nextDate: "2020-01-01", occurrences: 0 };
  expect(await finishNewSchedule(t.id, today, post, read)).toBeNull();
  expect(t.occurrences).toBe(72);
});

it("requires a real recurring end date at or after the entered first expense when supplied", () => {
  const first = "2026-03-01";
  expect(recurringDatesValid(first, first, "2026-02-28")).toBe(false);
  expect(recurringDatesValid(first, first, "2026-04-31")).toBe(false);
  expect(recurringDatesValid(first, "2026-03-02", null)).toBe(false);
  expect(recurringDatesValid(first, first, first)).toBe(true);
  expect(recurringDatesValid(first, first, null)).toBe(true);
});

it("stops current presets at the last loaded revenue month without shortening past or custom periods", () => {
  const today = "2026-04-15";
  expect(periodFor("this-year", today)).toEqual({ start: "2026-01-01", end: "2026-04-30" });
  expect(periodFor("this-quarter", today)).toEqual({ start: "2026-04-01", end: "2026-04-30" });
  expect(periodFor("this-year", "2024-02-01").end).toBe("2024-02-29");
  expect(periodFor("last-quarter", today).end).toBe("2026-03-31");
  expect(periodFor("custom", today, { start: "2026-04-01", end: "2026-05-01" }).end).toBe("2026-05-01");
});
