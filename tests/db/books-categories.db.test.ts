import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, seedStudio } from "./helpers/harness";

afterAll(closePool);

it("isolates category changes and audit history and refuses stale or reclassified income", async () => {
  const a = await seedStudio("books-a");
  const b = await seedStudio("books-b");
  const colleague = await seedMember(a, "staff");
  const desk = randomUUID();
  await adminQuery("insert into auth.users(id,email) values ($1,$2)", [desk, desk + "@harness.local"]);
  await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name) values ($1,$2,'Test desk')", [a.studioId, desk]);
  const insert = (user: string, studio: string, label: string) => asUser(user, q =>
    q("insert into public.practice_expense_categories(studio_id,key,label,kind) values ($1,'retail',$2,'income') returning revision", [studio, label]));
  const initial = (await insert(a.userId, a.studioId, "Retail")).rows[0].revision;
  await insert(b.userId, b.studioId, "Retail");
  const rename = (expected: string, label: string) => asUser(a.userId, q =>
    q("update public.practice_expense_categories set label=$2,revision=$3 where studio_id=$1 and key='retail' returning revision", [a.studioId, label, expected]));
  const saved = await rename(initial, "Products");
  expect(saved.rows[0].revision).not.toBe(initial);
  await expect(rename(initial, "Other")).rejects.toMatchObject({ code: "40001" });
  await expect(asUser(a.userId, q => q("update public.practice_expense_categories set kind='equipment' where studio_id=$1", [a.studioId]))).rejects.toMatchObject({ code: "23514" });
  for (const user of [colleague.userId, desk, b.userId]) {
    const result = await asUser(user, async q => [
      (await q("select * from public.practice_expense_categories where studio_id=$1", [a.studioId])).rows,
      (await q("select * from public.practice_finance_audit where studio_id=$1", [a.studioId])).rows,
      (await q("update public.practice_expense_categories set label='Denied' where studio_id=$1 returning key", [a.studioId])).rows,
    ]);
    expect(result).toEqual([[], [], []]);
    await expect(insert(user, a.studioId, "Unauthorized")).rejects.toMatchObject({ code: "42501" });
    for (const currency of ["CAD", "USD"]) {
      await expect(asUser(user, q => q(
        "insert into public.practice_finance_settings(studio_id,budget_currency) values ($1,$2)",
        [a.studioId, currency],
      ))).rejects.toMatchObject({ code: "42501" });
    }
  }
  await expect(asRole("anon", q => q("select * from public.practice_expense_categories"))).rejects.toMatchObject({ code: "42501" });
  const audit = await asUser(a.userId, q => q("select actor_id, action, detail from public.practice_finance_audit where studio_id=$1 order by id", [a.studioId]));
  expect(audit.rows).toHaveLength(2);
  expect(audit.rows[1]).toMatchObject({
    actor_id: a.practitionerId, action: "update",
    detail: { before: { label: "Retail", kind: "income" }, after: { label: "Products", kind: "income" } },
  });
});

it("undo voids both books atomically and discarded receipts cannot be attached", async () => {
  const { studioId, userId, practitionerId } = await seedStudio("books-undo");
  const batch = randomUUID();
  const receipt = randomUUID();
  const run = (sql: string, args: string[]) => asUser(userId, q => q(sql, args));
  await run("insert into public.practice_import_batches(id, studio_id, source, expense_count, income_count, fingerprint, created_by) values ($1,$2,'test',1,1,repeat('a',64),$3)", [batch, studioId, practitionerId]);
  const expense = (id: string | null, file: string | null) => asUser(userId, q =>
    q("insert into public.practice_expenses(studio_id,created_by,client_request_id,incurred_on,category_key,total_cents,currency,payment_method,import_batch_id,receipt_id) values ($1,$2,gen_random_uuid(),current_date,'rent',100,'CAD','cash',$3,$4)", [studioId, practitionerId, id, file]));
  await expense(batch, null);
  await run("insert into public.practice_external_income(studio_id,created_by,client_request_id,received_on,category_key,amount_cents,currency,import_batch_id) values ($1,$2,gen_random_uuid(),current_date,'retail',100,'CAD',$3)", [studioId, practitionerId, batch]);
  await run("update public.practice_import_batches set reversed_by=$1,reversed_at=now() where id=$2", [practitionerId, batch]);
  const result = await run("select voided_by from public.practice_expenses where import_batch_id=$1 union all select voided_by from public.practice_external_income where import_batch_id=$1", [batch]);
  expect(result.rows).toEqual([{ voided_by: practitionerId }, { voided_by: practitionerId }]);
  await expect(expense(batch, null)).rejects.toMatchObject({ code: "23514" });
  await expect(run("update public.practice_import_batches set reversed_by=null,reversed_at=null where id=$1", [batch])).rejects.toMatchObject({ code: "23514" });
  const register = (id: string) => run("insert into public.practice_expense_receipts(id,studio_id,storage_path,media_type,byte_size,sha256,uploaded_by) values ($1,$2,$3,'image/png',50,repeat('b',64),$4)", [id, studioId, studioId + "/" + id + ".png", practitionerId]);
  const discard = (id: string) => run("update public.practice_expense_receipts set discarded_at=now(),discarded_by=$1 where id=$2", [practitionerId, id]);
  await register(receipt);
  await discard(receipt);
  await expect(expense(null, receipt)).rejects.toMatchObject({ code: "23514" });
  const attached = randomUUID();
  await register(attached);
  const recurring = randomUUID();
  await run("insert into public.practice_recurring_expenses(id, studio_id, created_by, frequency, category_key, total_cents, currency, payment_method, first_receipt_id) values ($1,$2,$3,'m','rent',100,'CAD','cash',$4)", [recurring, studioId, practitionerId, attached]);
  await expect(discard(attached)).rejects.toMatchObject({ code: "23514" });
  await run("insert into public.practice_expenses(studio_id,created_by,client_request_id,incurred_on,category_key,total_cents,currency,payment_method,recurring_template_id,recurring_date,receipt_id) values ($1,$2,gen_random_uuid(),current_date,'rent',100,'CAD','cash',$3,current_date,$4)", [studioId, practitionerId, recurring, attached]);
  const advanced = await run("update public.practice_recurring_expenses set occurrences=1 where id=$1 returning first_receipt_id", [recurring]);
  expect(advanced.rows).toEqual([{ first_receipt_id: null }]);
  await expect(discard(attached)).rejects.toMatchObject({ code: "23514" });
  const replacement = randomUUID();
  await register(replacement);
  await run("update public.practice_expenses set receipt_id=$1 where recurring_template_id=$2", [replacement, recurring]);
  await discard(attached);
  await expect(discard(replacement)).rejects.toMatchObject({ code: "23514" });
});

it("commits one complete budget and its target per owner save and rolls back a failed replacement", async () => {
  const a = await seedStudio("budget-owner");
  const b = await seedStudio("budget-other");
  const staff = await seedMember(a, "staff");
  const save = (user: string, keys: string[], cents: number, currency = "CAD") => asUser(user, q =>
    q("select public.replace_practice_budget($1,$2::jsonb)", [a.studioId, JSON.stringify({
      currency, monthly: keys.map(categoryKey => ({ categoryKey, cents })), revenueTargetMonthlyCents: cents * 10,
    })]));
  const read = async () => (await adminQuery(`
    select b.category_key as category, b.monthly_cents::int as cents,
      s.revenue_target_monthly_cents::int as target,
      (select count(*)::int from public.practice_finance_audit where studio_id=$1 and entity='budget') as saves
    from public.practice_budgets b join public.practice_finance_settings s using(studio_id)
    where b.studio_id=$1`, [a.studioId])).rows;
  await expect(save(b.userId, ["rent"], 300)).rejects.toMatchObject({ code: "42501" });
  await expect(save(staff.userId, ["rent"], 300)).rejects.toMatchObject({ code: "42501" });
  await Promise.all([save(a.userId, ["rent"], 100), save(a.userId, ["utilities"], 200)]);
  const committed = await read();
  expect(committed).toHaveLength(1);
  expect([{ category: "rent", cents: 100, target: 1000, saves: 2 },
    { category: "utilities", cents: 200, target: 2000, saves: 2 }]).toContainEqual(committed[0]);
  await expect(save(a.userId, ["rent"], 999, "USD")).rejects.toMatchObject({ code: "23514" });
  await expect(save(a.userId, ["rent", "rent"], 999)).rejects.toMatchObject({ code: "23505" });
  expect(await read()).toEqual(committed);
});
