// Studio isolation and integrity of the provisional practice-expenses migration, against a
// throwaway LOCAL Postgres (PF_PG_URL, e.g. postgres://postgres@127.0.0.1:55432/hone_books_test). Skipped
// when PF_PG_URL is unset, so the normal unit lane never needs a database.
// Run: PF_PG_URL=... npx vitest run --config vitest.practice-finance-db.config.ts
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assertEmptyBooksDatabase, historyPrerequisites, localBooksTarget } from "./local-target";

const PG_URL = localBooksTarget(process.env.PF_PG_URL, "expenses");
const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "../..");

const ids = {
  studioA: "aaaaaaaa-0000-4000-8000-000000000001",
  studioB: "bbbbbbbb-0000-4000-8000-000000000002",
  ownerA: "aaaaaaaa-1111-4000-8000-000000000001",
  ownerB: "bbbbbbbb-1111-4000-8000-000000000002",
  staffA: "aaaaaaaa-2222-4000-8000-000000000001",
  pOwnerA: "aaaaaaaa-3333-4000-8000-000000000001",
  pOwnerB: "bbbbbbbb-3333-4000-8000-000000000002",
  pStaffA: "aaaaaaaa-4444-4000-8000-000000000001",
};

describe.skipIf(!PG_URL)("practice expenses: studio isolation (local Postgres)", () => {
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
  const insertExpense = (studio: string, creator: string, extra: Record<string, unknown> = {}) => {
    const row = { studio_id: studio, client_request_id: crypto.randomUUID(), incurred_on: "2026-11-03", vendor: "Dectro", category_key: "probes", total_cents: 11300, tax_cents: 1300, tax_recoverable: true, currency: "CAD", payment_method: "card", created_by: creator, ...extra };
    const cols = Object.keys(row);
    return db.query(`insert into public.practice_expenses (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`, Object.values(row));
  };

  beforeAll(async () => {
    await db.connect();
    await assertEmptyBooksDatabase(db, "expenses");
    await db.query(readFileSync(path.join(here, "stub-schema.sql"), "utf8"));
    await db.query(historyPrerequisites(readFileSync(path.join(root, "supabase/migrations/0446_sale_tax.sql"), "utf8")));
    await db.query(readFileSync(path.join(root, "supabase/migrations/0569_practice_expenses.sql"), "utf8"));
    await db.query(`insert into public.studios (id, name) values ($1, 'A'), ($2, 'B')`, [ids.studioA, ids.studioB]);
    await db.query(`insert into public.practitioners (id, studio_id, user_id, role) values ($1,$2,$3,'owner'), ($4,$5,$6,'owner'), ($7,$2,$8,'practitioner')`,
      [ids.pOwnerA, ids.studioA, ids.ownerA, ids.pOwnerB, ids.studioB, ids.ownerB, ids.pStaffA, ids.staffA]);
  });
  afterAll(async () => { await db.end(); });

  it("an owner adds and reads their own studio's expense", async () => {
    await as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA));
    const r = await as(ids.ownerA, () => db.query("select studio_id from public.practice_expenses"));
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows.every((x) => x.studio_id === ids.studioA)).toBe(true);
  });

  it("another studio's owner sees none of it and cannot write into it", async () => {
    const r = await as(ids.ownerB, () => db.query("select * from public.practice_expenses"));
    expect(r.rows).toHaveLength(0);
    await expect(as(ids.ownerB, () => insertExpense(ids.studioA, ids.pOwnerA))).rejects.toThrow(/row-level security/);
    const upd = await as(ids.ownerB, () => db.query("update public.practice_expenses set total_cents = 1 where studio_id = $1", [ids.studioA]));
    expect(upd.rowCount).toBe(0);
  });

  it("staff in the same studio and anonymous users see nothing", async () => {
    expect((await as(ids.staffA, () => db.query("select * from public.practice_expenses"))).rows).toHaveLength(0);
    await expect(as(ids.staffA, () => insertExpense(ids.studioA, ids.pStaffA))).rejects.toThrow(/row-level security/);
    await expect(as(null, () => db.query("select * from public.practice_expenses"))).rejects.toThrow(/permission denied/);
  });

  it("an owner cannot file an expense under another studio's practitioner", async () => {
    await expect(as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerB))).rejects.toThrow(/foreign key/);
  });

  it("a retried save with the same request id is refused, not duplicated", async () => {
    const req = crypto.randomUUID();
    await as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA, { client_request_id: req }));
    await expect(as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA, { client_request_id: req }))).rejects.toThrow(/practice_expenses_request_key/);
  });

  it("a recurring template creates one expense per date, however often it runs", async () => {
    const t = await as(ids.ownerA, () => db.query(`insert into public.practice_recurring_expenses (studio_id, frequency, next_date, category_key, total_cents, currency, payment_method, created_by) values ($1,'m','2026-10-01','rent',180000,'CAD','bank',$2) returning id`, [ids.studioA, ids.pOwnerA]));
    const tid = t.rows[0].id as string;
    await as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA, { recurring_template_id: tid, recurring_date: "2026-10-01", category_key: "rent", total_cents: 180000, tax_cents: 0, tax_recoverable: false }));
    await expect(as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA, { recurring_template_id: tid, recurring_date: "2026-10-01", category_key: "rent", total_cents: 180000, tax_cents: 0, tax_recoverable: false }))).rejects.toThrow(/practice_expenses_recurring_once/);
    await expect(as(ids.ownerB, () => insertExpense(ids.studioB, ids.pOwnerB, { recurring_template_id: tid, recurring_date: "2026-11-01" }))).rejects.toThrow(/foreign key|row-level/);
  });

  it("expenses are voided, never deleted, and a voided expense is frozen", async () => {
    const id = (await as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA))).rows[0].id as string;
    await expect(as(ids.ownerA, () => db.query("delete from public.practice_expenses where id = $1", [id]))).rejects.toThrow(/permission denied|voided, not deleted/);
    await as(ids.ownerA, () => db.query("update public.practice_expenses set voided_at = now(), voided_by = $2 where id = $1", [id, ids.pOwnerA]));
    await expect(as(ids.ownerA, () => db.query("update public.practice_expenses set total_cents = 5 where id = $1", [id]))).rejects.toThrow(/voided expense cannot change/);
  });

  it("every change is audited, the audit cannot be edited, and owners see only their studio's audit", async () => {
    const a = await as(ids.ownerA, () => db.query("select distinct studio_id, action from public.practice_expense_events"));
    expect(a.rows.every((x) => x.studio_id === ids.studioA)).toBe(true);
    expect(new Set(a.rows.map((x) => x.action))).toEqual(new Set(["created", "voided"]));
    expect((await as(ids.ownerB, () => db.query("select * from public.practice_expense_events"))).rows).toHaveLength(0);
    await expect(as(ids.ownerA, () => db.query("update public.practice_expense_events set action = 'created'"))).rejects.toThrow(/permission denied|append-only/);
  });

  it("money is stored as whole cents and impossible tax is refused", async () => {
    await expect(as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA, { total_cents: 100, tax_cents: 100 }))).rejects.toThrow(/tax_lt_total/);
    await expect(as(ids.ownerA, () => insertExpense(ids.studioA, ids.pOwnerA, { total_cents: "10.5" }))).rejects.toThrow(/invalid input syntax for type bigint/);
  });

  it("a receipt must live under its own studio's storage prefix", async () => {
    const rid = crypto.randomUUID();
    await expect(as(ids.ownerA, () => db.query(`insert into public.practice_expense_receipts (id, studio_id, storage_path, media_type, byte_size, sha256, uploaded_by) values ($1,$2,$3,'image/jpeg',10,$4,$5)`,
      [rid, ids.studioA, `${ids.studioB}/${rid}.jpg`, "a".repeat(64), ids.pOwnerA]))).rejects.toThrow(/path_studio/);
  });
});
