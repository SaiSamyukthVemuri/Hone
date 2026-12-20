import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { readIncome, readInbox } from "@/lib/practice-finance/repository";

function synthetic(failAfterFirst = false) {
  const calls: number[] = [];
  const db = createClient("https://synthetic.invalid", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(String(input));
      expect(url.searchParams.get("studio_id")).toBe("eq.studio");
      expect(url.searchParams.get("order")).toMatch(/id.asc$/);
      const offset = Number(url.searchParams.get("offset"));
      calls.push(offset);
      if (failAfterFirst && offset) return Response.json({ message: "page unavailable" }, { status: 400 });
      if (url.pathname.endsWith("/practice_expense_receipts")) return Response.json([{ id: "attached" }, { id: "reserved" }]);
      if (url.pathname.endsWith("/practice_recurring_expenses")) return Response.json([{ first_receipt_id: "reserved" }]);
      const size = Math.min(1003 - offset, Number(url.searchParams.get("limit")));
      return Response.json(Array.from({ length: size }, (_, i) => ({
        id: String(i + offset), amount_cents: 50, tax_cents: 0, currency: "CAD",
        receipt_id: i + offset === 1002 ? "attached" : "other",
      })));
    } },
  });
  return { db, calls };
}

it("reads tied income dates beyond the REST cap without duplicate income", async () => {
  const { db, calls } = synthetic();
  const income = await readIncome(db, "studio", "2026-01-01");
  expect(calls).toEqual([0, 499, 998]);
  expect(new Set(income?.map(x => x.id)).size).toBe(1003);
  expect(income?.reduce((sum, x) => sum + x.amountCents, 0)).toBe(50150);
});

it("does not present a receipt linked after the first thousand rows as unused", async () => {
  expect(await readInbox(synthetic().db, "studio")).toEqual([]);
});

it("refuses partial totals and incomplete receipt linkage on later page failure", async () => {
  const { db } = synthetic(true);
  expect(await readIncome(db, "studio", "2026-01-01")).toBeNull();
  expect(await readInbox(db, "studio")).toBeNull();
});
