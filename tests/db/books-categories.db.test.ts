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
  }
  await expect(asRole("anon", q => q("select * from public.practice_expense_categories"))).rejects.toMatchObject({ code: "42501" });
  const audit = await asUser(a.userId, q => q("select actor_id, action, detail from public.practice_finance_audit where studio_id=$1 order by id", [a.studioId]));
  expect(audit.rows).toHaveLength(2);
  expect(audit.rows[1]).toMatchObject({
    actor_id: a.practitionerId, action: "update",
    detail: { before: { label: "Retail", kind: "income" }, after: { label: "Products", kind: "income" } },
  });
});
