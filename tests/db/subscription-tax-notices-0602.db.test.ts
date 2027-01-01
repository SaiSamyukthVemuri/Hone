// 0602: the two owner emails about tax. Each is owed once per renewal, only to the owner of a running subscription, and only
// before the renewal it speaks of. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, verifyAuthUser, type UserQuery } from "./helpers/harness";

afterAll(closePool);

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + days * DAY).toISOString();

async function paidOwner() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Tax studio','Test owner','US') as a", [user])).rows[0].a.id as string;
  const [customer, subscription] = ["cus_" + user, "sub_" + user];
  expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + user, attempt, user, customer, subscription, "in_" + user])).rows[0].r).toBe("provisioned");
  await adminQuery("update public.hone_subscription_notices set sent_at=now() where attempt_id=$1", [attempt]);
  return { user, email, attempt, customer, subscription };
}
type Owner = Awaited<ReturnType<typeof paidOwner>>;
const owe = async (o: Owner, kind: string, at: string, subscription = o.subscription) =>
  (await adminQuery("select public.owe_hone_tax_notice($1,$2,$3,$4) as r", [o.attempt, subscription, kind, at])).rows[0].r as boolean;
const due = async (o: Owner) => (await adminQuery(
  "select kind, subscription_id, customer_id, recipient, deadline from public.hone_due_subscription_notices where recipient=$1 order by kind", [o.email])).rows;
const claim = async (o: Owner) => (await adminQuery("select public.claim_hone_subscription_notice($1) as j", [o.email])).rows[0].j;
const wasSent = async (o: Owner, at: string) => (await adminQuery("select public.hone_tax_start_was_sent($1,$2) as r", [o.attempt, at])).rows[0].r;

describe("0602: owner emails about tax", () => {
  it("one email per kind and renewal, however often Stripe repeats itself, with the renewal as its date", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    expect(await Promise.all([1, 2, 3].map(() => owe(o, "tax_start", at)))).toEqual([true, true, true]);
    expect(await owe(o, "tax_address", at)).toBe(true);
    const row = { subscription_id: o.subscription, customer_id: o.customer, recipient: o.email, deadline: new Date(at) };
    expect(await due(o)).toEqual([{ kind: "tax_address", ...row }, { kind: "tax_start", ...row }]);
    expect(await owe(o, "tax_start", inDays(37))).toBe(true);
    expect(await due(o)).toHaveLength(3);
  });

  it("goes through the same claim, last check and finish as every other owner email, once", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    await owe(o, "tax_start", at);
    expect(await wasSent(o, at)).toBe(false);
    const notice = await claim(o);
    expect(notice).toMatchObject({ kind: "tax_start", subscription_id: o.subscription, plan: "solo", studio_id: expect.any(String) });
    expect(await claim(o)).toBeNull();
    const authorize = (deadline: string) => adminQuery("select public.authorize_hone_subscription_notice($1,$2,$3,$4,$5) as r",
      [notice.id, notice.lease, o.email, "a".repeat(64), deadline]).then(({ rows }) => rows[0].r);
    expect(await authorize(inDays(8))).toBe(false);
    expect(await authorize(notice.deadline)).toBe(true);
    expect((await adminQuery("select public.finish_hone_subscription_notice($1,$2) as r", [notice.id, notice.lease])).rows[0].r).toBe(true);
    expect([await wasSent(o, at), await wasSent(o, inDays(37)), await due(o)]).toEqual([true, false, []]);
    expect(await owe(o, "tax_start", at)).toBe(true);
    expect(await due(o)).toEqual([]);
  });

  it("is not owed for another subscription, another kind or a studio that was canceled", async () => {
    const o = await paidOwner();
    expect(await owe(o, "tax_start", inDays(7), "sub_other")).toBe(false);
    expect(await owe(o, "receipt", inDays(7))).toBe(false);
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.subscription, o.customer, o.attempt, o.user]);
    expect(await owe(o, "tax_start", inDays(7))).toBe(false);
    expect((await adminQuery("select 1 from public.hone_subscription_notices where attempt_id=$1 and renews_at is not null", [o.attempt])).rowCount).toBe(0);
  });

  it("is dropped once the renewal has passed, the subscription is set to end, or it has ended", async () => {
    const [late, ending, ended] = [await paidOwner(), await paidOwner(), await paidOwner()];
    await owe(late, "tax_start", inDays(-1));
    for (const o of [ending, ended]) await owe(o, "tax_address", inDays(7));
    await adminQuery("update public.hone_signup_attempts set cancel_at=$2 where id=$1", [ending.attempt, inDays(7)]);
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [ended.subscription, ended.customer, ended.attempt, ended.user]);
    for (const o of [late, ending, ended]) expect((await due(o)).filter((r) => r.kind.startsWith("tax_"))).toEqual([]);
  });

  it("the renewal date belongs to these two kinds only", async () => {
    const o = await paidOwner();
    const insert = (kind: string, at: string | null) =>
      adminQuery("insert into public.hone_subscription_notices(attempt_id,invoice_id,kind,renews_at) values($1,$2,$3,$4)", [o.attempt, "in_" + randomUUID(), kind, at]);
    await expect(insert("tax_start", null)).rejects.toThrow(/hone_subscription_notices_renewal/);
    await expect(insert("receipt", inDays(7))).rejects.toThrow(/hone_subscription_notices_renewal/);
    await expect(insert("other", null)).rejects.toThrow(/hone_subscription_notices_kind_check/);
  });

  it("names the studio of each purchase, and nothing for one without a studio", async () => {
    const [a, b] = [await paidOwner(), await paidOwner()];
    const user = randomUUID();
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
    const open = (await adminQuery("select public.claim_hone_signup($1,'solo','Open studio','Test owner','US') as a", [user])).rows[0].a.id as string;
    await adminQuery("update public.studios set name='Second tax studio' where id=(select studio_id from public.hone_signup_attempts where id=$1)", [b.attempt]);
    const { rows } = await asRole("service_role", (q) => q("select attempt_id, studio_id, studio_name from public.hone_studios_of_purchases($1)", [[a.attempt, b.attempt, open, randomUUID()]]));
    expect(new Map(rows.map((r) => [r.attempt_id, r.studio_name]))).toEqual(new Map([[a.attempt, "Tax studio"], [b.attempt, "Second tax studio"]]));
    expect(rows.every((r) => /^[0-9a-f-]{36}$/.test(r.studio_id))).toBe(true);
  });

  it("only the server calls the three commands", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.owe_hone_tax_notice($1,'sub','tax_start',now())", [randomUUID()]))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q("select public.hone_tax_start_was_sent($1,now())", [randomUUID()]))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q("select * from public.hone_studios_of_purchases($1)", [[randomUUID()]]))).rejects.toThrow(/permission denied/);
    }
    expect((await asRole("service_role", (q) => q("select public.hone_tax_start_was_sent($1,now()) as r", [randomUUID()]))).rows[0].r).toBe(false);
  });

  it("the way back is refused while a tax email is saved; without one, down then up gives the same list, rules and commands", async () => {
    const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
    const UP = inTransaction("supabase/migrations/0602_subscription_tax_and_consent.sql");
    const DOWN = inTransaction("supabase/rollbacks/0602_subscription_tax_and_consent.down.sql");
    // 0652 and then 0656 changed the same list later, so they go back first and come again last.
    const LATER = ["0652_billing_emails_at_once", "0656_price_change_notice"].map((name) => ({
      up: inTransaction(`supabase/migrations/${name}.sql`), down: inTransaction(`supabase/rollbacks/${name}.down.sql`),
    }));
    const state = async (q: UserQuery) => ({
      view: (await q("select pg_get_viewdef('public.hone_due_subscription_notices'::regclass) as v")).rows[0].v,
      viewGrants: (await q("select grantee, privilege_type from information_schema.role_table_grants where table_schema='public' and table_name='hone_due_subscription_notices' order by 1,2")).rows,
      rules: (await q("select conname, pg_get_constraintdef(oid) as rule from pg_constraint where conrelid='public.hone_subscription_notices'::regclass order by 1")).rows,
      commands: (await q("select proname, md5(pg_get_functiondef(oid)) as body, proacl::text as grants from pg_proc where pronamespace='public'::regnamespace and proname in ('owe_hone_tax_notice','hone_tax_start_was_sent','hone_studios_of_purchases') order by 1")).rows,
    });
    const o = await paidOwner();
    await owe(o, "tax_start", inDays(7));
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      await q("delete from public.hone_checkout_consents");
      await q("savepoint before_down");
      await expect(q(DOWN)).rejects.toThrow(/a tax email is saved/);
      await q("rollback to savepoint before_down");
      await q("delete from public.hone_subscription_notices where renews_at is not null");
      const before = await state(q);
      for (const { down } of LATER.toReversed()) await q(down);
      await q(DOWN);
      const down = await state(q);
      expect(down.commands).toEqual([]);
      expect(down.view).not.toContain("renews_at");
      expect(down.viewGrants).toEqual(before.viewGrants);
      await q(UP);
      for (const { up } of LATER) await q(up);
      expect(await state(q)).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});
