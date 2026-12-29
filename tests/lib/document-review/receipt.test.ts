import { describe, expect, it } from "vitest";

import { readReceipt } from "@/lib/document-review/receipt";

function values(text: string) {
  return Object.fromEntries(readReceipt(text).fields.map(field => [field.key, field.value]));
}

describe("Reading expense receipts", () => {
  it("preserves source lines and checks the sum down to the cent", () => {
    const receipt = "Vendor: Dectro\nDate: 2026-01-12\nSubtotal: 40.00\nHST: 5.20\nTotal: CAD 45.20";
    expect(values(receipt)).toEqual({ vendor: "Dectro", date: "2026-01-12", currency: "CAD", total: "45.20", tax: "5.20" });
    const review = readReceipt(receipt);
    expect(review.warnings).toEqual([]);
    for (const field of review.fields) expect(receipt.split("\n")).toContain(field.source);
  });

  it("reads a heading, grouped digits, a local date and a labelled tax rate", () => {
    const receipt = "Medline Co.\r\nPurchase date: 2025/05/03\r\nSubtotal $1,000.00\r\nSales tax 5% $50.00\r\nGRAND TOTAL US$1,050.00";
    expect(values(receipt)).toEqual({ vendor: "Medline Co.", date: "2025-05-03", currency: "USD", total: "1050.00", tax: "50.00" });
  });

  it("matches an explicit currency outside the total", () => {
    expect(values("Currency CAD\nAmount Paid: $13.25")).toEqual({ currency: "CAD", total: "13.25" });
  });

  it("distinguishes a line labelled total tax from the grand total", () => {
    expect(values("CAD\nTotal tax: 1.25\nTotal paid: $12.25")).toEqual({ currency: "CAD", total: "12.25", tax: "1.25" });
  });

  it("never chooses between dollars by guessing the studio", () => {
    const receipt = "2026-01-01\nTotal $123.45";
    expect(values(receipt)).toEqual({ date: "2026-01-01", total: "123.45" });
    expect(readReceipt(receipt).warnings.join(" ")).toMatch(/currency/);
  });

  it.each([
    "Total: 12.34\nGrand total: CAD 88.40", "Subtotal: 300.00\nHST: 39.00",
    "Tax: 7.00\nTotal: 6.99 CAD", "Subtotal: 40.00\nGST: 2.00\nTotal CAD 42.01",
    "Total: CAD 54.00\nTax: US$4.00", "Currency: USD\nTotal: CA$20.00",
    "Total: CAD 54.00\nGST: 2.00\nPST: 2.00", "Total CAD 54.00\nTax: $4.OO",
    "Total: XYZ 135.00", "Total: 15,00 CAD", "Total: -20.00 CAD", "Total: $1599",
    "Total: 12.340 USD", "Total: 1.0O USD", "Total: CAD 0.00", "REFUND\nTotal: CAD 30.00",
  ])("withholds money on an ambiguous receipt %j", text => {
    const review = readReceipt(text);
    expect(review.fields.some(field => ["total", "tax"].includes(field.key))).toBe(false);
    expect(review.warnings.length).toBeGreaterThan(0);
  });

  it("leaves the owner to resolve repeated, ambiguous or invalid fields", () => {
    expect(values("Vendor: One\nMerchant: Two\n2026-01-01\n2026-01-02")).toEqual({});
    expect(values("Date: 11/12/2026\nDate: 2026-02-30")).toEqual({});
    expect(values("Item A 34.99\nCard 1111")).toEqual({});
    expect(values(" ")).toEqual({});
    expect(values("X".repeat(20000) + "\nTotal CAD 10.00")).toEqual({});
  });
});
