import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, expect, it } from "vitest";
import { asUser, closePool, resolveLocalDbUrl, seedStudio } from "./helpers/harness";

afterAll(closePool);

// Exercise the shipped SQL inside one rollback-only transaction on the
// disposable harness. Reject unexpected transaction boundaries before DDL.
function sql(path: string) {
  const script = readFileSync("supabase/" + path, "utf8");
  expect(script.match(/^\s*(?:begin|commit|rollback|end transaction)\s*;/gmi)?.map(s => s.trim()))
    .toEqual(["begin;", "commit;"]);
  return script.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
}

it("refuses a populated Books downgrade and rehearses both directions without persisting DDL", async () => {
  const down2 = sql("rollbacks/0570_practice_books_v2.down.sql");
  const down1 = sql("rollbacks/0569_practice_expenses.down.sql");
  const up1 = sql("migrations/0569_practice_expenses.sql");
  const up2 = sql("migrations/0570_practice_books_v2.sql");
  const down3 = sql("rollbacks/0598_books_stripe_fees.down.sql");
  const up3 = sql("migrations/0598_books_stripe_fees.sql");
  const down4 = sql("rollbacks/0713_books_import_audit_once.down.sql");
  const up4 = sql("migrations/0713_books_import_audit_once.sql");
  const owner = await seedStudio("books-rehearsal");
  const category = "select label from public.practice_expense_categories where studio_id=$1 and key='retail'";
  await asUser(owner.userId, q => q(
    "insert into public.practice_expense_categories(studio_id,key,label,kind) values ($1,'retail','Retail','income')",
    [owner.studioId],
  ));
  await asUser(owner.userId, q => q("select public.set_practice_stripe_fees_from($1,'2025-12-01','CAD')", [owner.studioId]));

  const client = new Client({ connectionString: resolveLocalDbUrl() });
  await client.connect();
  const state = async () => (await client.query(`
    select
      (select jsonb_agg(jsonb_build_array(c.relname,c.relrowsecurity,c.relacl::text) order by c.relname)
       from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r'
         and starts_with(c.relname, 'practice_')) as tables,
      (select jsonb_agg(jsonb_build_array(proname,md5(prosrc),proacl::text,prosecdef) order by proname)
       from pg_proc where pronamespace='public'::regnamespace and proname in
         ('initialize_studio_payment_jurisdiction_from_history','initialize_studio_payment_jurisdiction_from_history_v2')) as commands,
      (select jsonb_agg(jsonb_build_array(policyname,roles,cmd,qual,with_check) order by policyname) from pg_policies
       where schemaname='storage' and tablename='objects' and starts_with(policyname, 'practice_receipts_')) as policies,
      (select public from storage.buckets where id='practice-receipts') as published
  `)).rows[0];
  try {
    await client.query("begin");
    const initial = await state();
    expect(initial.tables).toHaveLength(12);
    expect(initial.commands).toHaveLength(2);
    expect(initial.published).toBe(false);
    expect(initial.policies).toHaveLength(3);
    await client.query(down4);
    await client.query("savepoint stripe_refusal");
    await expect(client.query(down3)).rejects.toMatchObject({
      code: "23514", message: expect.stringContaining("books_stripe_fees rollback: data exists"),
    });
    await client.query("rollback to savepoint stripe_refusal");
    await client.query("set local hone.books_rollback_confirmed = 'yes'");
    await client.query(down3);
    await client.query("set local hone.books_rollback_confirmed = ''");
    const withoutStripeFees = await state();
    expect(withoutStripeFees.tables).toHaveLength(10);
    await client.query("savepoint refusal");
    await expect(client.query(down2)).rejects.toMatchObject({
      code: "23514", message: expect.stringContaining("practice_books_v2 rollback: data exists"),
    });
    await client.query("rollback to savepoint refusal");
    // Same documented recovery path as the local Books rehearsal. The
    // confirmation is transaction-local and no commit path exists here.
    await client.query("set local hone.books_rollback_confirmed = 'yes'");
    await client.query(down2);
    const intermediate = await state();
    expect(intermediate.tables).toHaveLength(4);
    await client.query(down1);
    expect(await state()).toMatchObject({ tables: null, policies: null, published: false });
    await client.query(up1);
    expect(await state()).toEqual(intermediate);
    await client.query(up2);
    expect(await state()).toEqual(withoutStripeFees);
    await client.query(up3);
    await client.query(up4);
    expect(await state()).toEqual(initial);
    await client.query("rollback");
    expect((await client.query(category, [owner.studioId])).rows).toEqual([{ label: "Retail" }]);
  } finally {
    try { await client.query("rollback"); } finally { await client.end(); }
  }
});

it("books-04 records one completion across competing transactions and preserves later reversals", async () => {
  const { studioId, userId, practitionerId } = await seedStudio("books-audit-replay");
  const batch = crypto.randomUUID();
  const write = (action: string) => asUser(userId, q => q(
    "insert into public.practice_finance_audit(studio_id,actor_id,entity,entity_id,action) values($1,$2,'import_batch',$3,$4) returning id",
    [studioId, practitionerId, batch, action],
  ));
  const results = await Promise.all([write("import"), write("import")]);
  expect(results.flatMap(result => result.rows)).toHaveLength(1);
  expect((await write("import")).rows).toHaveLength(0);
  expect((await write("reverse")).rows).toHaveLength(1);
  const history = await asUser(userId, q => q(
    "select action from public.practice_finance_audit where studio_id=$1 and entity_id=$2 order by id", [studioId, batch],
  ));
  expect(history.rows).toEqual([{ action: "import" }, { action: "reverse" }]);
});
