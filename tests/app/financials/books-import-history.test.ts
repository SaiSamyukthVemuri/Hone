import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { importHistoryAction, reverseBatchAction } from "@/app/(app)/financials/books/actions";

const { client, identity, revalidate } = vi.hoisted(() => ({ client: vi.fn(), identity: vi.fn(), revalidate: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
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

it("reports an uncertain undo when the database client returns a failed update", async () => {
  const id = "12000000-0000-4000-8000-000000000003";
  identity.mockResolvedValue({ practitioner: { id: "owner", role: "owner" }, studio: { id: "studio", timezone: "UTC" } });
  const updates: URLSearchParams[] = [];
  client.mockResolvedValue(createClient("https://synthetic.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/studio_tax_settings")) return Response.json([], { headers: { "content-range": "*/0" } });
      if (url.pathname.endsWith("/practice_import_batches")) updates.push(url.searchParams);
      return Response.json({ message: "private details" }, { status: 500 });
    } },
  }));
  const outcome = await reverseBatchAction(id);
  expect(updates).toHaveLength(1);
  expect(updates[0]!.get("studio_id")).toBe("eq.studio");
  expect(updates[0]!.get("id")).toBe("eq." + id);
  expect(updates[0]!.get("reversed_at")).toBe("is.null");
  expect(outcome).toMatchObject({ ok: false, incomplete: true, message: expect.stringContaining("Reload Books") });
  expect(JSON.stringify(outcome)).not.toContain("private details");
  identity.mockResolvedValue({ practitioner: { role: "practitioner" }, studio: { id: "studio", timezone: "UTC" } });
  expect(await reverseBatchAction(id)).toMatchObject({ ok: false });
  expect(updates).toHaveLength(1);
});

it.each(["expense", "income", "late"])("pauses duplicate checks on a missing %s history page", async fault => {
  identity.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "studio", timezone: "UTC" } });
  client.mockResolvedValue(createClient("https://synthetic.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/studio_tax_settings")) return Response.json([], { headers: { "content-range": "*/0" } });
      const isExpense = url.pathname.endsWith("/practice_expenses");
      if (isExpense && fault === "late" && !Number(url.searchParams.get("offset"))) {
        return Response.json(Array.from({ length: 500 }, (_, i) => ({ ...expense, id: String(i) })));
      }
      if (isExpense === (fault !== "income")) return new Response(null, { status: 204 });
      return Response.json([]);
    } },
  }));
  expect(await importHistoryAction("studio", start, end)).toBeNull();
});

it.each(["empty", "no-content", "null", "different", "same"])("requires an exact batch acknowledgement for undo (%s)", async mode => {
  const id = "12000000-0000-4000-8000-0000000000AA";
  identity.mockResolvedValue({ practitioner: { id: "owner", role: "owner" }, studio: { id: "studio", timezone: "UTC" } });
  revalidate.mockClear();
  const updates = vi.fn();
  client.mockResolvedValue(createClient("https://synthetic.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/studio_tax_settings")) return Response.json([], { headers: { "content-range": "*/0" } });
      if (url.pathname.endsWith("/practice_import_batches")) updates();
      if (mode === "empty" || mode === "no-content") return new Response(null, { status: mode === "empty" ? 200 : 204 });
      if (mode === "null") return Response.json(null);
      return Response.json({ id: mode === "different" ? id.replace("AA", "bb") : id.toLowerCase() });
    } },
  }));
  expect(await reverseBatchAction(id)).toMatchObject(mode === "same" ? { ok: true } : { ok: false, incomplete: true });
  expect(updates).toHaveBeenCalledTimes(1);
  expect(revalidate).toHaveBeenCalledTimes(mode === "same" ? 1 : 0);
});
