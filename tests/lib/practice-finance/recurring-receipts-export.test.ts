import { describe, expect, it } from "vitest";

import { buildAccountantExport, paymentsCsv } from "@/lib/practice-finance/accountant-export";
import { findExpenseDuplicates } from "@/lib/practice-finance/duplicates";
import { previousPeriod, periodFor, sameLastYear } from "@/lib/practice-finance/period";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { checkReceiptUpload, disabledReceiptReader, fixtureReceiptReader, receiptStorageKey, reviewFromReceipt } from "@/lib/practice-finance/receipt-capture";
import { planRecurring, type RecurringExpense } from "@/lib/practice-finance/recurring";

import { expense } from "./fixtures";

const template: RecurringExpense = {
  id: "t1", studioId: "s1", frequency: "m", nextDate: "2026-01-31", anchorDay: 31, endDate: null, occurrences: 0, paused: false,
  template: { vendor: "Landlord", categoryKey: "rent", totalCents: 180000, taxCents: 0, taxRecoverable: false, businessUsePercent: 100, currency: "CAD", paymentMethod: "bank", notes: null },
};

describe("recurring expenses (Freshbos schedule)", () => {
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

describe("export for accountant", () => {
  const pnl = buildProfitAndLoss({ currency: "CAD", fromMonth: "2026-11", toMonth: "2026-11", revenue: [], expenses: [expense({ vendor: "=HYPERLINK(\"http://x\")" })] });
  it("payments leave out client names", () => {
    const csv = paymentsCsv([{ localDate: "2026-11-03", type: "Payment", cents: 12000, clientName: "Jane Client", serviceName: "Electrolysis 30", method: "card", reference: "pi_1" }], "cad");
    expect(csv).not.toMatch(/Jane/);
    expect(csv).toMatch(/120\.00/);
  });
  it("escapes formula injection and names the receipt file", () => {
    const files = buildAccountantExport({ studioName: "Willow", currency: "CAD", taxLabel: "GST/HST", fromLocal: "2026-11-01", toLocal: "2026-11-30", pnl, expenses: [expense({ vendor: "=HYPERLINK(\"http://x\")", receiptId: "r" })], payments: null, outstanding: null, receiptFileName: () => "receipts/a.jpg" });
    const ledger = files.find((f) => f.name === "expenses.csv")!.text;
    expect(ledger).toMatch(/"'=HYPERLINK/);
    expect(ledger).toMatch(/receipts\/a\.jpg/);
    expect(files.map((f) => f.name)).toEqual(["README.txt", "summary.csv", "profit-and-loss.csv", "expenses.csv", "tax-summary.csv"]);
    expect(files.find((f) => f.name === "tax-summary.csv")!.text).toMatch(/not available in Hone yet/);
  });
});
