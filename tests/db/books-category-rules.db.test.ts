import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, seedStudio } from "./helpers/harness";

afterAll(closePool);

const RULE = JSON.stringify({ match: "is", vendor: "Dectro", categoryKey: "supplies" });

it("keeps category rules private to the owner and append-only", async () => {
  const a = await seedStudio("rules-a");
  const b = await seedStudio("rules-b");
  const staff = await seedMember(a, "staff");
  const desk = randomUUID();
  await adminQuery("insert into auth.users(id,email) values ($1,$2)", [desk, desk + "@harness.local"]);
  await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name) values ($1,$2,'Test desk')", [a.studioId, desk]);
  const save = (user: string, actor: string) => asUser(user, q =>
    q("insert into public.practice_finance_audit(studio_id,actor_id,entity,entity_id,action,detail) values ($1,$2,'expense',gen_random_uuid(),'category_rule_saved',$3::jsonb)", [a.studioId, actor, RULE]));
  const read = (user: string) => asUser(user, q => q("select detail from public.practice_finance_audit where studio_id=$1 and action='category_rule_saved'", [a.studioId]));
  await save(a.userId, a.practitionerId);
  expect((await read(a.userId)).rows).toEqual([{ detail: JSON.parse(RULE) }]);
  for (const user of [staff.userId, desk, b.userId]) {
    expect((await read(user)).rows).toEqual([]);
    await expect(save(user, a.practitionerId)).rejects.toMatchObject({ code: "42501" });
  }
  await expect(save(a.userId, staff.practitionerId)).rejects.toMatchObject({ code: "42501" });
  await expect(asRole("anon", q => q("select 1 from public.practice_finance_audit"))).rejects.toMatchObject({ code: "42501" });
  await expect(adminQuery("update public.practice_finance_audit set detail='{}' where studio_id=$1", [a.studioId])).rejects.toMatchObject({ code: "23514" });
});

it("keeps the order and the details that tell a rule's move from the owner's own", async () => {
  const a = await seedStudio("rules-order");
  const run = (sql: string, args: unknown[]) => asUser(a.userId, q => q(sql, args));
  const note = (action: string) => run("insert into public.practice_finance_audit(studio_id,actor_id,entity,entity_id,action,detail) values ($1,$2,'expense',gen_random_uuid(),$3,'{}')", [a.studioId, a.practitionerId, action]);
  const { rows: [expense] } = await run("insert into public.practice_expenses(studio_id,created_by,client_request_id,incurred_on,vendor,category_key,total_cents,tax_cents,currency,payment_method) values ($1,$2,gen_random_uuid(),current_date,'Dectro','other',11300,1300,'CAD','card') returning id", [a.studioId, a.practitionerId]);
  const file = (to: string) => run("update public.practice_expenses set category_key=$3 where studio_id=$1 and id=$2", [a.studioId, expense.id, to]);
  await note("category_rules_started");
  await file("supplies");
  await note("category_rules_applied");
  await file("other");
  const order = await run("select what from (select action as what, at from public.practice_finance_audit where studio_id=$1 union all select after_row->>'category_key', at from public.practice_expense_events where studio_id=$1 and action='updated') x order by at", [a.studioId]);
  expect(order.rows.map((r: { what: string }) => r.what)).toEqual(["category_rules_started", "supplies", "category_rules_applied", "other"]);
  const created = await run("select actor_user, after_row->>'vendor' as vendor, after_row->>'recurring_template_id' as recurring, after_row->>'import_batch_id' as batch from public.practice_expense_events where studio_id=$1 and expense_id=$2 and action='created'", [a.studioId, expense.id]);
  expect(created.rows).toEqual([{ actor_user: a.userId, vendor: "Dectro", recurring: null, batch: null }]);
});

it("records who moved a category and leaves the amounts alone", async () => {
  const a = await seedStudio("rules-move");
  const b = await seedStudio("rules-move-other");
  const run = (user: string, sql: string, args: unknown[]) => asUser(user, q => q(sql, args));
  const { rows: [expense] } = await run(a.userId, "insert into public.practice_expenses(studio_id,created_by,client_request_id,incurred_on,vendor,category_key,total_cents,tax_cents,currency,payment_method) values ($1,$2,gen_random_uuid(),current_date,'Dectro','other',11300,1300,'CAD','card') returning id", [a.studioId, a.practitionerId]);
  const move = (user: string, from: string, to: string) => run(user, "update public.practice_expenses set category_key=$3 where studio_id=$1 and id=$2 and category_key=$4 and voided_at is null and lines is null returning category_key, total_cents::int as total, tax_cents::int as tax", [a.studioId, expense.id, to, from]);
  expect((await move(b.userId, "other", "supplies")).rows).toEqual([]);
  expect((await move(a.userId, "other", "supplies")).rows).toEqual([{ category_key: "supplies", total: 11300, tax: 1300 }]);
  expect((await move(a.userId, "other", "supplies")).rows).toEqual([]);
  const history = await run(a.userId, "select actor_user, before_row->>'category_key' as from_key, after_row->>'category_key' as to_key from public.practice_expense_events where studio_id=$1 and action='updated'", [a.studioId]);
  expect(history.rows).toEqual([{ actor_user: a.userId, from_key: "other", to_key: "supplies" }]);
  expect((await run(b.userId, "select 1 from public.practice_expense_events where studio_id=$1", [a.studioId])).rows).toEqual([]);
});
