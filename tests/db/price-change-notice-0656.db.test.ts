// 0656: the owner email about a new price, at least 30 days before. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, verifyAuthUser, type UserQuery } from "./helpers/harness";

afterAll(closePool);

const DAY = 86_400_000;
const dayIn = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

async function paidOwner() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Price studio','Test owner','US') as a", [user])).rows[0].a.id as string;
  const [customer, subscription] = ["cus_" + user, "sub_" + user];
  expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + user, attempt, user, customer, subscription, "in_" + user])).rows[0].r).toBe("provisioned");
  await adminQuery("update public.hone_subscription_notices set sent_at=now() where attempt_id=$1", [attempt]);
  return { user, email, attempt, customer, subscription };
}
type Owner = Awaited<ReturnType<typeof paidOwner>>;
const owe = async (o: Owner, from: string, next = 5900, old = 4900, subscription = o.subscription) =>
  (await adminQuery("select public.owe_hone_price_change($1,$2,$3,$4,$5) as r", [o.attempt, subscription, old, next, from])).rows[0].r as string;
const due = async (o: Owner) => (await adminQuery("select kind, invoice_id, deadline from public.hone_due_subscription_notices where recipient=$1", [o.email])).rows;
const claim = async (o: Owner) => (await adminQuery("select public.claim_hone_subscription_notice($1) as j", [o.email])).rows[0].j;

describe("0656: the email about a new price", () => {
  it("is owed once, also when it is asked for at the same moment, and says the day and both amounts", async () => {
    const o = await paidOwner();
    const from = dayIn(60);
    expect((await Promise.all([1, 2, 3].map(() => owe(o, from)))).toSorted()).toEqual(["already", "already", "owed"]);
    expect(await due(o)).toEqual([{ kind: "price_change", invoice_id: `price:${from}:4900:5900`, deadline: new Date(from + "T00:00:00Z") }]);
  });

  it("goes through the same claim, last check and finish as every other owner email, once", async () => {
    const o = await paidOwner();
    const from = dayIn(60);
    await owe(o, from);
    const notice = await claim(o);
    expect(notice).toMatchObject({ kind: "price_change", subscription_id: o.subscription, plan: "solo" });
    expect((await adminQuery("select public.authorize_hone_subscription_notice($1,$2,$3,$4,$5) as r",
      [notice.id, notice.lease, o.email, "a".repeat(64), notice.deadline])).rows[0].r).toBe(true);
    expect((await adminQuery("select public.finish_hone_subscription_notice($1,$2) as r", [notice.id, notice.lease])).rows[0].r).toBe(true);
    expect(await owe(o, from)).toBe("already");
    expect(await due(o)).toEqual([]);
  });

  it("an owner who was told one price is not told another one for a coming day", async () => {
    const o = await paidOwner();
    await owe(o, dayIn(60));
    expect(await owe(o, dayIn(60), 6900)).toBe("other");
    expect(await owe(o, dayIn(90))).toBe("other");
    expect(await due(o)).toHaveLength(1);
  });

  it("is not due with less than 30 days left, and a later day is then allowed", async () => {
    const o = await paidOwner();
    await owe(o, dayIn(60));
    await adminQuery("update public.hone_subscription_notices set renews_at=now() + interval '29 days' where attempt_id=$1 and kind='price_change'", [o.attempt]);
    expect(await due(o)).toEqual([]);
    expect(await owe(o, dayIn(70))).toBe("owed");
  });

  it("is refused for less than 31 days, more than a year, the same price or no price", async () => {
    const o = await paidOwner();
    for (const [from, next] of [[dayIn(30), 5900], [dayIn(400), 5900], [dayIn(60), 4900], [dayIn(60), 0]] as const) {
      await expect(owe(o, from, next)).rejects.toThrow(/31 to 366 days/);
    }
  });

  it("goes to nobody whose subscription ends, has ended or is another one", async () => {
    const [ending, ended, later] = [await paidOwner(), await paidOwner(), await paidOwner()];
    await adminQuery("update public.hone_signup_attempts set cancel_at=now() + interval '10 days' where id=$1", [ending.attempt]);
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [ended.subscription, ended.customer, ended.attempt, ended.user]);
    expect(await owe(ending, dayIn(60))).toBe("not_renewing");
    expect(await owe(ended, dayIn(60))).toBe("not_renewing");
    expect(await owe(later, dayIn(60), 5900, 4900, "sub_other")).toBe("not_renewing");
    await owe(later, dayIn(60));
    await adminQuery("update public.hone_signup_attempts set cancel_at=now() + interval '10 days' where id=$1", [later.attempt]);
    expect((await due(later)).filter((n) => n.kind === "price_change")).toEqual([]);
  });

  it("the list for the day says who was told, and shows an owner without access or with an unsent email as not told", async () => {
    const [told, waiting, suspended, gone] = [await paidOwner(), await paidOwner(), await paidOwner(), await paidOwner()];
    const from = dayIn(61);
    for (const o of [told, waiting, suspended, gone]) await owe(o, from);
    await adminQuery("update public.practitioners set active=false where user_id=$1", [suspended.user]);
    expect(await due(suspended)).toEqual([]);
    const notice = await claim(told);
    await adminQuery("select public.authorize_hone_subscription_notice($1,$2,$3,$4,$5)", [notice.id, notice.lease, told.email, "a".repeat(64), notice.deadline]);
    await adminQuery("select public.finish_hone_subscription_notice($1,$2)", [notice.id, notice.lease]);
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [gone.subscription, gone.customer, gone.attempt, gone.user]);
    const list = async (next: number) => new Map((await asRole("service_role", (q) => q("select * from public.hone_price_change_told(4900,$1,$2)", [next, from]))).rows.map((r) => [r.subscription_id, r.told_at]));
    const rows = await list(5900);
    expect(rows.get(told.subscription)).toBeInstanceOf(Date);
    for (const o of [waiting, suspended]) expect(rows.get(o.subscription)).toBeNull();
    expect(rows.has(gone.subscription)).toBe(false);
    expect((await list(6900)).size).toBe(0);
    await expect(asRole("authenticated", (q) => q("select * from public.hone_price_change_told(4900,5900,$1)", [from]))).rejects.toThrow(/permission denied/);
  });

  it("only the server calls the command", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.owe_hone_price_change($1,'sub',4900,5900,$2)", [randomUUID(), dayIn(60)]))).rejects.toThrow(/permission denied/);
    }
    expect((await asRole("service_role", (q) => q("select public.owe_hone_price_change($1,'sub',4900,5900,$2) as r", [randomUUID(), dayIn(60)]))).rows[0].r).toBe("not_renewing");
  });

  it("the way back is refused while such an email is saved; without one, down then up gives the same list, rules and command", async () => {
    const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
    const UP = inTransaction("supabase/migrations/0656_price_change_notice.sql");
    const DOWN = inTransaction("supabase/rollbacks/0656_price_change_notice.down.sql");
    const state = async (q: UserQuery) => ({
      view: (await q("select pg_get_viewdef('public.hone_due_subscription_notices'::regclass) as v")).rows[0].v,
      viewGrants: (await q("select grantee, privilege_type from information_schema.role_table_grants where table_schema='public' and table_name='hone_due_subscription_notices' order by 1,2")).rows,
      rules: (await q("select conname, pg_get_constraintdef(oid) as rule from pg_constraint where conrelid='public.hone_subscription_notices'::regclass order by 1")).rows,
      commands: (await q("select md5(pg_get_functiondef(oid)) as body, proacl::text as grants from pg_proc where pronamespace='public'::regnamespace and proname in ('owe_hone_price_change','hone_price_change_told') order by proname")).rows,
    });
    await owe(await paidOwner(), dayIn(60));
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      await q("savepoint before_down");
      await expect(q(DOWN)).rejects.toThrow(/a price change email is saved/);
      await q("rollback to savepoint before_down");
      await q("delete from public.hone_subscription_notices where kind='price_change'");
      const before = await state(q);
      await q(DOWN);
      const down = await state(q);
      expect(down.commands).toEqual([]);
      expect(down.view).not.toContain("price_change");
      expect(down.viewGrants).toEqual(before.viewGrants);
      await q(UP);
      expect(await state(q)).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});
