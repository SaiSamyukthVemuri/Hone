import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { asRole, asUser, closePool, seedMember, seedStudio } from "./helpers/harness";

afterAll(closePool);

const initial = {
  received_on: "2026-01-15", category_key: "retail", amount_cents: 12345, tax_cents: 100, currency: "CAD",
  original_currency: null, original_amount_cents: null, description: "Retail",
};
const replacement = {
  ...initial, received_on: "2026-02-10", amount_cents: -15000, tax_cents: -1000,
  original_currency: "USD", original_amount_cents: -10800, description: "Refund",
};

async function fixture(imported = false) {
  const owner = await seedStudio("income");
  const { studioId, practitionerId, userId } = owner;
  const batchId = imported ? randomUUID() : null;
  const id = randomUUID();
  await asUser(userId, async q => {
    if (batchId) await q(
      "insert into public.practice_import_batches(id,studio_id,source,expense_count,income_count,fingerprint,created_by) values ($1,$2,'test',0,1,repeat('a',64),$3)",
      [batchId, studioId, practitionerId],
    );
    await q(`insert into public.practice_external_income
      (id, studio_id, created_by, client_request_id, received_on, category_key, amount_cents, tax_cents, currency, description, import_batch_id)
      values ($1,$2,$3,gen_random_uuid(),'2026-01-15','retail',12345,100,'CAD','Retail',$4)`, [id, studioId, practitionerId, batchId]);
  });
  const correct = (request = randomUUID(), draft = replacement, original = initial, user = userId) =>
    asUser(user, async q => (await q("select public.correct_practice_income($1,$2,$3,$4,$5) as entry",
      [studioId, id, request, original, draft])).rows[0].entry);
  const rows = () => asUser(userId, async q =>
    (await q(`select id, received_on::text, amount_cents::int, tax_cents::int, original_amount_cents::int, original_currency,
      voided_by, import_batch_id from public.practice_external_income where studio_id=$1 order by received_on`, [studioId])).rows);
  return { owner, id, correct, rows, batchId };
}

it("replaces once across concurrent retries, retains the audit and lets undo void the corrected imported refund", async () => {
  const { owner, correct, id, rows, batchId } = await fixture(true);
  const request = randomUUID();
  const [first, second] = await Promise.all([correct(request), correct(request)]);
  expect(first).toEqual(second);
  expect(first.id).not.toBe(id);
  expect(await rows()).toEqual([
    expect.objectContaining({ id, amount_cents: 12345, voided_by: owner.practitionerId }),
    expect.objectContaining({ id: first.id, amount_cents: -15000, tax_cents: -1000, received_on: "2026-02-10",
      original_currency: "USD", original_amount_cents: -10800, import_batch_id: batchId, voided_by: null }),
  ]);
  await expect(correct(request, { ...replacement, amount_cents: -15001 })).rejects.toMatchObject({ code: "40001" });
  await asUser(owner.userId, async q => {
    const audit = await q("select entity_id,actor_id,detail from public.practice_finance_audit where studio_id=$1 and action='correct'", [owner.studioId]);
    expect(audit.rows).toEqual([{ entity_id: id, actor_id: owner.practitionerId, detail: { replacement_id: first.id } }]);
    await q("update public.practice_import_batches set reversed_at=now(), reversed_by=$1 where id=$2", [owner.practitionerId, batchId]);
  });
  expect((await rows()).filter(r => !r.voided_by)).toHaveLength(0);
  await expect(correct(request)).rejects.toMatchObject({ code: "40001" });
});

it("refuses stale dates and amounts, preserves the original after a failed insert and resolves competing edits once", async () => {
  const { correct, rows } = await fixture();
  const before = await rows();
  for (const stale of [{ ...initial, received_on: "2026-01-16" }, { ...initial, amount_cents: 12346 }]) {
    await expect(correct(undefined, replacement, stale)).rejects.toMatchObject({ code: "40001" });
  }
  await expect(correct(undefined, { ...replacement, tax_cents: -16000 })).rejects.toMatchObject({ code: "23514" });
  expect(await rows()).toEqual(before);
  const competing = await Promise.allSettled([correct(), correct(undefined, { ...replacement, amount_cents: -18500 })]);
  expect(competing.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect((await rows()).filter(r => !r.voided_by)).toHaveLength(1);
});

it("refuses a staff member, a different owner and a signed-out caller", async () => {
  const { owner, id, correct, rows } = await fixture();
  const staff = await seedMember(owner, "staff");
  const other = await seedStudio("other");
  for (const who of [staff, other]) {
    await expect(correct(undefined, replacement, initial, who.userId)).rejects.toMatchObject({ code: "42501" });
  }
  await expect(asRole("anon", q => q("select public.correct_practice_income($1,$2,$3,$4,$5)",
    [owner.studioId, id, randomUUID(), initial, replacement]))).rejects.toMatchObject({ code: "42501" });
  expect(await rows()).toEqual([expect.objectContaining({ id, amount_cents: 12345, voided_by: null })]);
});
