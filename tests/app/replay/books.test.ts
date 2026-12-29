import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as books from "@/app/(app)/financials/books/actions";
import { DEFAULT_CATEGORIES } from "@/lib/practice-finance/categories";
import { replayPair } from "../../helpers/replay";

const studio = "b0000000-0000-4000-8000-000000000001";
const actor = "b0000000-0000-4000-8000-000000000002";
const id = "b0000000-0000-4000-8000-000000000003";
const when = "2026-01-02";
const expense = { incurredOn: when, vendor: "Synthetic", categoryKey: "rent", total: "10", tax: "0", taxRecoverable: false, businessUsePercent: "100", paymentMethod: "cash", notes: "" };
const income = { receivedOn: when, categoryKey: "retail", amount: "20", tax: "0", description: "Synthetic" };
const recurring = { clientRequestId: id, frequency: "m", firstDate: when, endDate: when, form: expense };
const batch = { clientRequestId: id, source: "fixture", expenses: [expense], income: [income] };
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
const files = new Map<string, Blob>();
const fees = new Map<string, number>();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ studio: { id: studio, timezone: "UTC" }, practitioner: { id: actor, role: "owner" } }),
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/practice-finance/stripe-records", () => ({
  booksStripeFeesOn: () => true, loadStripeFees: async () => ({ book: [...fees] }),
}));
vi.mock("@/lib/practice-finance/owner-fee-check", () => ({
  checkFeesForOwner: async () => {
    fees.set("txn_fixture", 123);
    return { ok: true, complete: true };
  },
}));

function matches(row: Row, key: string, value: string) {
  if (["select", "order", "offset", "limit"].includes(key)) return true;
  if (value.startsWith("eq.")) return String(row[key]) === value.slice(3);
  if (value.startsWith("neq.")) return String(row[key]) !== value.slice(4);
  if (value.startsWith("gte.")) return String(row[key]) >= value.slice(4);
  if (value.startsWith("lte.")) return String(row[key]) <= value.slice(4);
  if (value.startsWith("in.(")) return value.slice(4, -1).split(",").includes(String(row[key]));
  if (value === "is.null") return row[key] == null;
  throw new Error(`Unhandled filter ${key} ${value}`);
}

// Distinct clients; constraints from 0569/0570. RPCs, storage and Stripe are simulated.
function client() {
  const db = createClient("https://db.example.test", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const table = pathname.split("/").at(-1)!;
      const body = init?.body && JSON.parse(String(init.body));
      if (pathname.includes("/rpc/")) {
        tables[table] = [body];
        return new Response(null, { status: 204 });
      }
      const rows = tables[table];
      if (!rows) throw new Error(`Unexpected table ${table}`);
      let selected: Row[];
      if (init?.method === "POST") {
        selected = [];
        for (const data of Array.isArray(body) ? body : [body]) {
          // 0713 serializes completed import audit inserts. The DB suite exercises the real trigger.
          if (table === "practice_finance_audit" && data.entity === "import_batch" && data.action === "import" &&
            rows.some(row => row.studio_id === data.studio_id && row.entity_id === data.entity_id && row.action === "import")) continue;
          const prior = rows.find(row => row.studio_id === data.studio_id && data.key && data.key === row.key);
          if (prior && searchParams.has("on_conflict")) {
            Object.assign(prior, data);
            continue;
          }
          if (rows.some(row => (data.id && data.id === row.id) || (row.studio_id === data.studio_id && (
            (data.client_request_id && data.client_request_id === row.client_request_id)
            || (data.recurring_template_id && data.recurring_template_id === row.recurring_template_id && data.recurring_date === row.recurring_date)
          )))) return Response.json({ code: "23505" }, { status: 409 });
          const saved = { id: crypto.randomUUID(), created_at: new Date().toISOString(), occurrences: 0, paused: false, ...data };
          rows.push(saved);
          selected.push(saved);
        }
      } else {
        selected = rows.filter(row => Array.from(searchParams).every(([key, value]) => matches(row, key, value)));
        if (init?.method === "PATCH") for (const row of selected) Object.assign(row, body);
      }
      const headers = { "content-range": `*/${selected.length}` };
      if (init?.method === "HEAD") return new Response(null, { headers });
      if (!searchParams.has("select")) return new Response(null, { status: 204 });
      if (new Headers(init?.headers).get("accept")?.includes("object")) {
        return selected.length === 1 ? Response.json(selected[0]) : Response.json({ code: "PGRST116" }, { status: 406 });
      }
      return Response.json(selected, { headers });
    } },
  });
  return { from: db.from.bind(db), rpc: db.rpc.bind(db), storage: { from: () => ({
    upload: async (key: string, bytes: Uint8Array<ArrayBuffer>) => {
      if (files.has(key)) return { error: { statusCode: "409" } };
      files.set(key, new Blob([bytes]));
      return { error: null };
    },
    download: async (key: string) => ({ data: files.get(key), error: null }),
    remove: async ([key]: string[]) => ({ error: files.delete(key) ? null : "absent" }),
  }) } };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 1, 1) });
  files.clear();
  fees.clear();
  tables = {
    studios: [{ id: studio, created_at: "2026-01-15T00:00:00Z" }], studio_tax_settings: [], practice_expense_categories: [],
    practice_expenses: [], practice_external_income: [], practice_recurring_expenses: [], practice_expense_receipts: [],
    practice_import_batches: [], practice_finance_audit: [],
  };
});
afterEach(() => { vi.useRealTimers(); });

async function twice<T extends { ok: boolean }>(run: () => Promise<T>) {
  const results = await replayPair(run);
  expect(results).toContainEqual(expect.objectContaining({ ok: true }));
  return results;
}

it("books-01 saveExpenseAction accepts a replay and allows another purchase with a fresh key", async () => {
  const save = (clientRequestId: string) => books.saveExpenseAction({ clientRequestId, form: expense });
  const results = await twice(() => save(id));
  expect(results[0]).toEqual(results[1]);
  expect(tables.practice_expenses).toMatchObject([{ total_cents: 1000 }]);
  expect(await save(actor)).toMatchObject({ ok: true });
  expect(tables.practice_expenses).toHaveLength(2);
});
it("books-02 saveIncomeAction replays one sale", async () => {
  const results = await twice(() => books.saveIncomeAction({ clientRequestId: id, form: income }));
  expect(results[0]).toEqual(results[1]);
  expect(tables.practice_external_income).toMatchObject([{ amount_cents: 2000 }]);
});
it("books-03 saveRecurringAction materializes one occurrence", async () => {
  const results = await twice(() => books.saveRecurringAction(recurring));
  expect(results[0]).toEqual(results[1]);
  expect(tables.practice_recurring_expenses).toMatchObject([{ id, occurrences: 1 }]);
  expect(tables.practice_expenses).toMatchObject([{ recurring_template_id: id, total_cents: 1000 }]);
});
it("books-04 importBatchAction records one import and refuses changed rows", async () => {
  await twice(() => books.importBatchAction(batch));
  expect(await books.importBatchAction({ ...batch, income: [] })).toMatchObject({ ok: false });
  expect(tables.practice_import_batches).toHaveLength(1);
  expect(tables.practice_expenses).toMatchObject([{ import_batch_id: id }]);
  expect(tables.practice_external_income).toMatchObject([{ import_batch_id: id }]);
  expect(tables.practice_finance_audit).toMatchObject([{ action: "import" }]);
});
it("books-05 reverseBatchAction transitions only an open batch", async () => {
  tables.practice_import_batches.push({ id, studio_id: studio });
  await twice(() => books.reverseBatchAction(id));
  expect(tables.practice_import_batches).toMatchObject([{ reversed_by: actor, reversed_at: new Date().toISOString() }]);
});
it("books-06 bulkCategorizeAction audits the transition once", async () => {
  tables.practice_expenses.push({ id, studio_id: studio, category_key: "rent", incurred_on: when, total_cents: 1000, tax_cents: 0 });
  const results = await twice(() => books.bulkCategorizeAction([id], "software"));
  for (const result of results) expect(result).toMatchObject({ ok: true, updated: [{ id, categoryKey: "software" }] });
  expect(await books.bulkCategorizeAction([id], "software")).toMatchObject({ ok: true, updated: [{ id, categoryKey: "software" }] });
  expect(tables.practice_expenses).toMatchObject([{ category_key: "software" }]);
  expect(tables.practice_finance_audit).toMatchObject([{ action: "bulk_categorize", detail: { ids: [id] } }]);
});
it("books-07 answerFeeOverlapAction persists the owner's choice", async () => {
  tables.practice_expenses.push({ id, studio_id: studio, total_cents: 1000, tax_cents: 0 });
  await twice(() => books.answerFeeOverlapAction([id], "same"));
  expect(tables.practice_expenses).toMatchObject([{ stripe_fee_overlap: "same" }]);
});
it("books-08 reconcileCurrencyAction preserves the original and audits once", async () => {
  tables.practice_external_income.push({ id, studio_id: studio, amount_cents: 800, currency: "USD" });
  await twice(() => books.reconcileCurrencyAction({ kind: "income", id, amount: "11.00" }));
  expect(tables.practice_external_income).toMatchObject([{ amount_cents: 1100, currency: "CAD", original_amount_cents: 800, original_currency: "USD" }]);
  expect(tables.practice_finance_audit).toHaveLength(1);
});
it("books-09 saveCategoriesAction preserves one row per key", async () => {
  await twice(() => books.saveCategoriesAction(DEFAULT_CATEGORIES));
  expect(tables.practice_expense_categories.map(c => c.key)).toEqual(DEFAULT_CATEGORIES.map(c => c.key));
});
it("books-10 saveBudgetsAction replaces a monthly plan", async () => {
  const plan = { monthly: [{ categoryKey: "rent", cents: 10000 }], revenueTargetMonthlyCents: null };
  await twice(() => books.saveBudgetsAction(plan));
  expect(tables.replace_practice_budget).toMatchObject([{ p_studio_id: studio, p_plan: plan }]);
});
it("books-11 setStripeFeesFromAction saves the chosen month", async () => {
  await twice(() => books.setStripeFeesFromAction("2025-01-01"));
  expect(tables.set_practice_stripe_fees_from).toMatchObject([{ p_studio_id: studio, p_from: "2025-01-01" }]);
});
it("books-12 checkStripeFeesAction reads back the simulated fee", async () => {
  const pair = await twice(books.checkStripeFeesAction);
  for (const result of pair) expect(result).toEqual({ ok: true, fees: [["txn_fixture", 123]] });
});
it("books-13 uploadReceiptAction stores one object and one metadata row", async () => {
  const fd = new FormData();
  fd.set("file", new File(["%PDF-1.4\nsynthetic"], "proof.pdf"));
  fd.set("clientRequestId", id);
  const results = await twice(() => books.uploadReceiptAction(fd));
  expect(results[0]).toEqual(results[1]);
  expect(files.size).toBe(1);
  expect(tables.practice_expense_receipts).toMatchObject([{ storage_path: [...files.keys()][0], uploaded_by: actor }]);
});
it("books-14 discardReceiptAction hides and removes a receipt", async () => {
  files.set("fixture", new Blob());
  tables.practice_expense_receipts.push({ id, studio_id: studio, storage_path: "fixture" });
  await twice(() => books.discardReceiptAction(id));
  expect(files.size).toBe(0);
  expect(tables.practice_expense_receipts).toMatchObject([{ discarded_by: actor }]);
});
it.each([
  ["books-15 voidExpenseAction", "practice_expenses", books.voidExpenseAction],
  ["books-16 voidIncomeAction", "practice_external_income", books.voidIncomeAction],
] as const)("%s preserves one void", async (_, table, action) => {
  tables[table].push({ id, studio_id: studio });
  await twice(() => action(id));
  expect(tables[table]).toMatchObject([{ voided_by: actor, voided_at: new Date().toISOString() }]);
});
it("books-17 rejects an expense key reused for a different price", async () => {
  const save = (total: string) => books.saveExpenseAction({ clientRequestId: id, form: { ...expense, total } });
  expect((await save("10")).ok).toBe(true);
  expect((await save("12")).ok).toBe(false);
  expect(tables.practice_expenses).toMatchObject([{ total_cents: 1000 }]);
});
it("books-18 rejects an income key reused for a different sale", async () => {
  const save = (amount: string) => books.saveIncomeAction({ clientRequestId: id, form: { ...income, amount } });
  expect((await save("20")).ok).toBe(true);
  expect((await save("25")).ok).toBe(false);
  expect(tables.practice_external_income).toMatchObject([{ amount_cents: 2000 }]);
});
it("books-19 never claims a changed recurring schedule was saved", async () => {
  expect((await books.saveRecurringAction(recurring)).ok).toBe(true);
  const mismatch = await books.saveRecurringAction({ ...recurring, frequency: "w" });
  expect(mismatch.ok).toBe(false);
  expect(mismatch).not.toHaveProperty("saved");
  expect(tables.practice_recurring_expenses).toMatchObject([{ frequency: "m" }]);
});

it("books-20 old receipt forms survive lost metadata and an hour-late retry", async () => {
  const fd = new FormData();
  fd.set("file", new File(["%PDF-1.4\nlegacy"], "proof.pdf"));
  const first = await books.uploadReceiptAction(fd);
  expect(first.ok).toBe(true);
  // Preserve storage as it would be after a crash between upload and metadata insert.
  tables.practice_expense_receipts = [];
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await books.uploadReceiptAction(fd)).toEqual(first);
  expect(files.size).toBe(1);
  expect(tables.practice_expense_receipts).toHaveLength(1);
});
it("books-21 a different receipt cannot replace an uploaded file on replay", async () => {
  const fd = new FormData();
  fd.set("clientRequestId", id);
  fd.set("file", new File(["%PDF-1.4\nfirst"], "proof.pdf"));
  expect((await books.uploadReceiptAction(fd)).ok).toBe(true);
  fd.set("file", new File(["%PDF-1.4\nother"], "proof.pdf"));
  expect((await books.uploadReceiptAction(fd)).ok).toBe(false);
  expect(files.size).toBe(1);
  expect(await [...files.values()][0].text()).toBe("%PDF-1.4\nfirst");
  expect(tables.practice_expense_receipts).toHaveLength(1);
});
