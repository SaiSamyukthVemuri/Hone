// Studio isolation, integrity and rollback for migrations/0570_practice_books_v2.sql against a throwaway
// LOCAL Postgres (PF_PG_URL). Skipped when PF_PG_URL is unset.
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assertEmptyBooksDatabase, historyPrerequisites, localBooksTarget } from "./local-target";

const PG_URL = localBooksTarget(process.env.PF_PG_URL, "books");
const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "../..");
const sql = (f: string) => readFileSync(path.join(root, "supabase", f), "utf8");

const ids = {
  studioA: "aaaaaaaa-0000-4000-8000-000000000001", studioB: "bbbbbbbb-0000-4000-8000-000000000002",
  ownerA: "aaaaaaaa-1111-4000-8000-000000000001", ownerB: "bbbbbbbb-1111-4000-8000-000000000002", staffA: "aaaaaaaa-2222-4000-8000-000000000001",
  pOwnerA: "aaaaaaaa-3333-4000-8000-000000000001", pOwnerB: "bbbbbbbb-3333-4000-8000-000000000002", pStaffA: "aaaaaaaa-4444-4000-8000-000000000001",
  batchA: "aaaaaaaa-5555-4000-8000-000000000001",
};

describe.skipIf(!PG_URL)("practice books v2: isolation, integrity and rollback (local Postgres)", () => {
  const db = new Client({ connectionString: PG_URL });
  async function as<T>(userId: string | null, fn: () => Promise<T>): Promise<T> {
    await db.query("begin");
    try {
      await db.query(`set local role ${userId ? "authenticated" : "anon"}`);
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? ""]);
      const out = await fn();
      await db.query("commit");
      return out;
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
  }
  const ins = (table: string, row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    return db.query(`insert into public.${table} (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning *`, Object.values(row));
  };
  const income = (studio: string, creator: string, extra: Record<string, unknown> = {}) =>
    ins("practice_external_income", { studio_id: studio, client_request_id: crypto.randomUUID(), received_on: "2024-06-01", category_key: "retail", amount_cents: 11300, tax_cents: 1300, currency: "CAD", created_by: creator, ...extra });
  const expense = (studio: string, creator: string, extra: Record<string, unknown> = {}) =>
    ins("practice_expenses", { studio_id: studio, client_request_id: crypto.randomUUID(), incurred_on: "2026-11-03", category_key: "ppe", total_cents: 11300, tax_cents: 1300, tax_recoverable: true, currency: "CAD", payment_method: "card", created_by: creator, ...extra });

  beforeAll(async () => {
    await db.connect();
    await assertEmptyBooksDatabase(db, "books");
    await db.query(readFileSync(path.join(here, "stub-schema.sql"), "utf8"));
    await db.query(historyPrerequisites(readFileSync(path.join(root, "supabase/migrations/0446_sale_tax.sql"), "utf8")));
    await db.query(sql("migrations/0569_practice_expenses.sql"));
    await db.query(sql("migrations/0570_practice_books_v2.sql"));
    await db.query(`insert into public.studios (id, name, created_at) values ($1, 'A', '2025-03-01T12:00:00Z'), ($2, 'B', '2025-03-01T12:00:00Z')`, [ids.studioA, ids.studioB]);
    await db.query(`insert into public.practitioners (id, studio_id, user_id, role) values ($1,$2,$3,'owner'), ($4,$5,$6,'owner'), ($7,$2,$8,'practitioner')`,
      [ids.pOwnerA, ids.studioA, ids.ownerA, ids.pOwnerB, ids.studioB, ids.ownerB, ids.pStaffA, ids.staffA]);
  });
  afterAll(async () => { await db.end(); });

  it("the reversal trigger can read its studio's roster but not another studio's", async () => {
    const roster = (userId: string) => as(userId, async () =>
      (await db.query("select id from public.practitioners order by id")).rows.map((row) => row.id));
    expect(await roster(ids.ownerA)).toEqual([ids.pOwnerA, ids.pStaffA]);
    expect(await roster(ids.ownerB)).toEqual([ids.pOwnerB]);
  });

  it("owners keep categories, budgets and income to their own studio", async () => {
    await as(ids.ownerA, async () => {
      await ins("practice_expense_categories", { studio_id: ids.studioA, key: "custom_lamp", label: "Magnifier lamps", kind: "equipment" });
      await ins("practice_budgets", { studio_id: ids.studioA, category_key: "probes", monthly_cents: 30000 });
      await income(ids.studioA, ids.pOwnerA);
    });
    const seen = await as(ids.ownerB, async () => [
      (await db.query("select count(*)::int n from public.practice_expense_categories")).rows[0].n,
      (await db.query("select count(*)::int n from public.practice_budgets")).rows[0].n,
      (await db.query("select count(*)::int n from public.practice_external_income")).rows[0].n,
    ]);
    expect(seen).toEqual([0, 0, 0]);
    await expect(as(ids.ownerB, () => income(ids.studioA, ids.pOwnerB))).rejects.toThrow();
    await expect(as(ids.ownerB, () => ins("practice_budgets", { studio_id: ids.studioA, category_key: "rent", monthly_cents: 1 }))).rejects.toThrow();
  });

  it("staff and anonymous users see nothing and can't write", async () => {
    expect(await as(ids.staffA, async () => (await db.query("select count(*)::int n from public.practice_external_income")).rows[0].n)).toBe(0);
    await expect(as(ids.staffA, () => income(ids.studioA, ids.pStaffA))).rejects.toThrow();
    await expect(as(null, () => db.query("select * from public.practice_expense_categories"))).rejects.toThrow();
  });

  it("the database itself refuses a category delete, even for a privileged session", async () => {
    await expect(db.query("delete from public.practice_expense_categories where key = 'custom_lamp'")).rejects.toThrow(/never delete/);
  });

  it("categories are never deleted, keep their kind, and a merge is permanent", async () => {
    await expect(as(ids.ownerA, () => db.query("delete from public.practice_expense_categories where key = 'custom_lamp'"))).rejects.toThrow();
    await expect(as(ids.ownerA, () => db.query("update public.practice_expense_categories set kind = 'operating' where key = 'custom_lamp'"))).rejects.toThrow(/accounting group/);
    await as(ids.ownerA, async () => {
      await ins("practice_expense_categories", { studio_id: ids.studioA, key: "machines", label: "Treatment machines", kind: "equipment" });
      await db.query("update public.practice_expense_categories set merged_into = 'machines' where key = 'custom_lamp'");
    });
    await expect(as(ids.ownerA, () => db.query("update public.practice_expense_categories set merged_into = null where key = 'custom_lamp'"))).rejects.toThrow(/permanent/);
  });

  it("treatment income Hone already records can't be entered again", async () => {
    await expect(as(ids.ownerA, () => income(ids.studioA, ids.pOwnerA, { category_key: "electrolysis", received_on: "2025-03-01" }))).rejects.toThrow(/already record/);
    const before = await as(ids.ownerA, () => income(ids.studioA, ids.pOwnerA, { category_key: "electrolysis", received_on: "2025-02-28" }));
    expect(before.rowCount).toBe(1);
    await expect(as(ids.ownerA, () => db.query("update public.practice_external_income set amount_cents = 1 where id = $1", [before.rows[0].id]))).rejects.toThrow(/void and re-enter/);
    await expect(as(ids.ownerA, () => db.query("delete from public.practice_external_income where id = $1", [before.rows[0].id]))).rejects.toThrow();
  });

  it("split lines must add up to the receipt, in the database too", async () => {
    await expect(as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { lines: JSON.stringify([{ categoryKey: "ppe", amountCents: 5000, taxCents: 500 }, { categoryKey: "sterilization", amountCents: 6000, taxCents: 800 }]) }))).rejects.toThrow(/lines_sum/);
    const ok = await as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { lines: JSON.stringify([{ categoryKey: "ppe", amountCents: 5000, taxCents: 500 }, { categoryKey: "sterilization", amountCents: 6300, taxCents: 800 }]) }));
    expect(ok.rowCount).toBe(1);
  });

  it("an import batch is studio-bound and reversible without deleting rows", async () => {
    await as(ids.ownerA, async () => {
      await ins("practice_import_batches", { id: ids.batchA, studio_id: ids.studioA, source: "Notion: synthetic", expense_count: 1, income_count: 1, fingerprint: "a".repeat(64), created_by: ids.pOwnerA });
      await expense(ids.studioA, ids.pOwnerA, { import_batch_id: ids.batchA });
      await income(ids.studioA, ids.pOwnerA, { import_batch_id: ids.batchA });
    });
    await expect(as(ids.ownerB, () => expense(ids.studioB, ids.pOwnerB, { import_batch_id: ids.batchA }))).rejects.toThrow();
    const reverse = (actor: string) => as(ids.ownerA, () => db.query(
      "update public.practice_import_batches set reversed_at = now(), reversed_by = $1 where id = $2", [actor, ids.batchA],
    ));
    await expect(reverse(ids.pStaffA)).rejects.toThrow(/Invalid import reversal/);
    expect((await reverse(ids.pOwnerA)).rowCount).toBe(1);
    const records = await as(ids.ownerA, () => db.query(
      `select voided_by, voided_at is not null as voided from public.practice_expenses where import_batch_id = $1
       union all
       select voided_by, voided_at is not null from public.practice_external_income where import_batch_id = $1`, [ids.batchA],
    ));
    expect(records.rows).toEqual([
      { voided_by: ids.pOwnerA, voided: true },
      { voided_by: ids.pOwnerA, voided: true },
    ]);
    await expect(as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { import_batch_id: ids.batchA }))).rejects.toThrow(/import was undone/);
    await expect(as(ids.ownerA, () => income(ids.studioA, ids.pOwnerA, { import_batch_id: ids.batchA }))).rejects.toThrow(/import was undone/);
    await expect(as(ids.ownerA, () => ins("practice_import_batches", { id: crypto.randomUUID(), studio_id: ids.studioA, source: "x", expense_count: 0, income_count: 0, created_by: ids.pOwnerA }))).rejects.toThrow(/fingerprint/);
  });

  it("refunds are negative with matching tax, and a foreign amount keeps its own currency", async () => {
    const refund = await as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { total_cents: -4520, tax_cents: -520 }));
    expect(refund.rows[0].total_cents).toBe("-4520");
    await expect(as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { total_cents: -4520, tax_cents: 520 }))).rejects.toThrow(/tax_lt_total/);
    await expect(as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { total_cents: 0, tax_cents: 0, tax_recoverable: false }))).rejects.toThrow();
    const foreign = await as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { total_cents: 30142, tax_cents: 0, tax_recoverable: false, original_currency: "USD", original_amount_cents: 21570 }));
    expect(foreign.rows[0].original_currency).toBe("USD");
    await expect(as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { total_cents: 100, tax_cents: 0, tax_recoverable: false, original_currency: "CAD", original_amount_cents: 100 }))).rejects.toThrow(/original_differs/);
    await expect(as(ids.ownerA, () => income(ids.studioA, ids.pOwnerA, { amount_cents: -2500, tax_cents: -288 }))).resolves.toBeTruthy();
  });

  it("a record's currency changes only when the old amount is kept as the original", async () => {
    const usd = await as(ids.ownerA, () => expense(ids.studioA, ids.pOwnerA, { total_cents: 2900, tax_cents: 0, tax_recoverable: false, currency: "USD" }));
    const id = usd.rows[0].id;
    await expect(as(ids.ownerA, () => db.query("update public.practice_expenses set currency = 'CAD', total_cents = 3912 where id = $1", [id]))).rejects.toThrow(/keep the original/);
    await as(ids.ownerA, () => db.query("update public.practice_expenses set currency = 'CAD', total_cents = 3912, original_currency = 'USD', original_amount_cents = 2900 where id = $1", [id]));
    const inc = await as(ids.ownerA, () => income(ids.studioA, ids.pOwnerA, { currency: "USD", amount_cents: 5000, tax_cents: 0 }));
    const iid = inc.rows[0].id;
    await expect(as(ids.ownerA, () => db.query("update public.practice_external_income set amount_cents = 6000 where id = $1", [iid]))).rejects.toThrow(/void and re-enter/);
    await as(ids.ownerA, () => db.query("update public.practice_external_income set currency = 'CAD', amount_cents = 6800, tax_cents = 0, original_currency = 'USD', original_amount_cents = 5000 where id = $1", [iid]));
    const after = await as(ids.ownerA, async () => (await db.query("select currency, amount_cents, original_currency, original_amount_cents from public.practice_external_income where id = $1", [iid])).rows[0]);
    expect(after).toEqual({ currency: "CAD", amount_cents: "6800", original_currency: "USD", original_amount_cents: "5000" });
  });

  it("rejects foreign, inactive and duplicate income categories and records the real actor", async () => {
    const key = "custom_training";
    const category = { studio_id: ids.studioA, key, label: "Training", kind: "income" };
    await as(ids.ownerA, () => ins("practice_expense_categories", category));
    await expect(as(ids.ownerA, () => ins("practice_expense_categories", { ...category, key: "custom_repeat", label: "  TRAINING " }))).rejects.toThrow();
    await expect(as(ids.ownerB, () => income(ids.studioB, ids.pOwnerB, { category_key: key }))).rejects.toThrow();
    await as(ids.ownerA, () => income(ids.studioA, ids.pOwnerA, { category_key: key }));
    await as(ids.ownerA, () => db.query("update public.practice_expense_categories set archived_at = now() where key = $1", [key]));
    await expect(as(ids.ownerA, () => income(ids.studioA, ids.pOwnerA, { category_key: key }))).rejects.toThrow();
    const rows = await as(ids.ownerA, () => db.query("select actor_id, action from public.practice_finance_audit where entity='category' and detail->'after'->>'key'=$1 order by id", [key]));
    expect(rows.rows).toEqual([{actor_id: ids.pOwnerA, action: "insert"}, {actor_id: ids.pOwnerA, action: "update"}]);
  });

  it("refuses a stale upsert without overwriting a newer category or creating audit noise", async () => {
    const key = "custom_revision";
    const write = (label: string, revision: string) => as(ids.ownerA, () => db.query(
      `insert into public.practice_expense_categories (studio_id,key,label,kind,revision)
       values ($1,$2,$3,'income',$4) on conflict (studio_id,key) do update
       set label=excluded.label,revision=excluded.revision returning revision`,
      [ids.studioA, key, label, revision],
    ));
    const baseline = (await write("Original", "00000000-0000-4000-8000-000000000001")).rows[0].revision;
    const updated = (await write("Current", baseline)).rows[0].revision;
    expect(updated).not.toBe(baseline);
    await expect(write("Outdated", baseline)).rejects.toMatchObject({ code: "40001" });
    await write("Current", updated);
    const audit = await as(ids.ownerA, () => db.query(
      "select detail->'after'->>'label' as label from public.practice_finance_audit where entity='category' and detail->'after'->>'key'=$1 order by id", [key],
    ));
    expect(audit.rows).toEqual([{ label: "Original" }, { label: "Current" }]);
  });

  it("the audit log is append-only and an owner can only write as themselves", async () => {
    await as(ids.ownerA, () => ins("practice_finance_audit", { studio_id: ids.studioA, actor_id: ids.pOwnerA, entity: "budget", action: "save" }));
    await expect(as(ids.ownerA, () => db.query("delete from public.practice_finance_audit"))).rejects.toThrow();
    await expect(as(ids.ownerA, () => ins("practice_finance_audit", { studio_id: ids.studioA, actor_id: ids.pStaffA, entity: "budget", action: "save" }))).rejects.toThrow();
  });

  it("rollback refuses while data exists, and runs cleanly once confirmed", async () => {
    await expect(db.query(sql("rollbacks/0570_practice_books_v2.down.sql"))).rejects.toThrow(/data exists/);
    await db.query("rollback").catch(() => undefined);
    await db.query("set hone.books_rollback_confirmed = 'yes'");
    await db.query(sql("rollbacks/0570_practice_books_v2.down.sql"));
    await db.query(sql("rollbacks/0569_practice_expenses.down.sql"));
    const left = (await db.query("select count(*)::int n from pg_tables where schemaname = 'public' and tablename like 'practice_%'")).rows[0].n;
    expect(left).toBe(0);
    await db.query("reset hone.books_rollback_confirmed");
  });
});
