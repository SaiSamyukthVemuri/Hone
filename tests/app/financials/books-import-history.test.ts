import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { importHistoryAction } from "@/app/(app)/financials/books/actions";

const { client, identity } = vi.hoisted(() => ({ client: vi.fn(), identity: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: identity }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }),
}));

const start = "2021-01-01", end = "2021-12-31";
const expense = { id: "a", incurred_on: start, vendor: null, total_cents: "123", tax_cents: 0, category_key: "rent", voided_at: null };
const income = { id: "b", received_on: end, amount_cents: "-321", tax_cents: "0", category_key: "retail" };

function books(expenses: Record<string, unknown>[], incomes: Record<string, unknown>[], fault?: "move" | "receipt") {
  const reads: URLSearchParams[] = [];
  identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "studio", timezone: "UTC" } });
  client.mockResolvedValue(createClient("https://synthetic.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const { pathname, searchParams: query } = new URL(String(input));
      if (pathname.endsWith("/studio_tax_settings")) return Response.json([], { headers: { "content-range": "*/0" } });
      reads.push(query);
      const columns = query.get("select")!.split(",");
      if (fault === "receipt" && columns.includes("practice_expense_receipts(sha256)")) {
        return Response.json({ message: "relationship unavailable" }, { status: 400 });
      }
      const offset = Number(query.get("offset"));
      const rows = pathname.endsWith("/practice_expenses") ? expenses : incomes;
      const page = rows.slice(fault === "move" && offset ? offset + 1 : offset, offset + Number(query.get("limit")));
      return Response.json(page.map(row => Object.fromEntries(columns.map(name => [name, row[name]]))));
    } },
  }));
  return reads;
}

it("returns only duplicate inputs in order, including ties and voids, without fetching full records", async () => {
  const reads = books([expense, { ...expense, id: "b", vendor: "Store", category_key: "ppe", receipt_reference: "ref", voided_at: end }], [income, income, { ...income, voided_at: end }]);
  const first = { voidedAt: null, incurredOn: start, totalCents: 123, vendor: null, receiptReference: null, categoryKey: "rent" };
  const sale = { voidedAt: null, receivedOn: end, amountCents: -321, categoryKey: "retail" };
  expect(await importHistoryAction("studio", start, end)).toStrictEqual({
    expenses: [first, { ...first, vendor: "Store", categoryKey: "ppe", receiptReference: "ref", voidedAt: end }],
    income: [sale, sale, { ...sale, voidedAt: end }],
  });
  expect(reads.map(q => q.get("order")).sort()).toEqual(["incurred_on.asc,id.asc", "received_on.asc,id.asc"]);
  for (const query of reads) {
    expect(query.get("studio_id")).toBe("eq.studio");
    expect(query.getAll(query.get("order")!.split(".")[0]!)).toEqual(["gte." + start, "lte." + end]);
    expect(query.get("select")).not.toMatch(/notes|lines|description|import_batch_id/);
  }
});

it.each(["tax_cents", "original_amount_cents"])("refuses unsafe %s on either side, even if the other read fails", async field => {
  books([{ ...expense, [field]: "9007199254740992" }], []);
  await expect(importHistoryAction("studio", start, end)).rejects.toThrow(/whole number of cents/);
  books([], [{ ...income, [field]: "1.5" }], "receipt");
  await expect(importHistoryAction("studio", start, end)).rejects.toThrow(/whole number of cents/);
});

it("refuses receipt errors and retries shifted pages before refusing incomplete history", async () => {
  books([], [income], "receipt");
  expect(await importHistoryAction("studio", start, end)).toBeNull();
  const reads = books(Array.from({ length: 501 }, (_, i) => ({ ...expense, id: String(i) })), [], "move");
  expect(await importHistoryAction("studio", start, end)).toBeNull();
  expect(reads.map(q => Number(q.get("offset")))).toEqual([0, 0, 499, 0, 499, 0, 499]);
});

it("refuses other studios, invalid dates and non-owners before reading any history", async () => {
  const reads = books([expense], [income]);
  expect(await importHistoryAction("other", start, end)).toBeNull();
  expect(await importHistoryAction("studio", end, start)).toBeNull();
  expect(await importHistoryAction("studio", "2021-02-29", end)).toBeNull();
  identity.mockResolvedValueOnce({ practitioner: { role: "staff" }, studio: { id: "studio" } });
  expect(await importHistoryAction("studio", start, end)).toBeNull();
  expect(reads).toEqual([]);
});
