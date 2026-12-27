// 0652: the owner email before a renewal, the emails of one purchase sent at once, and invoices Hone carried out already.
// Synthetic studios only.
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
const owe = async (o: Owner, at: string, subscription = o.subscription) =>
  (await adminQuery("select public.owe_hone_renewal_notice($1,$2,$3) as r", [o.attempt, subscription, at])).rows[0].r as boolean;
const due = async (o: Owner) => (await adminQuery(
  "select kind, subscription_id, customer_id, recipient, deadline from public.hone_due_subscription_notices where recipient=$1 order by kind", [o.email])).rows;
const claim = async (o: Owner) => (await adminQuery("select public.claim_hone_subscription_notice($1) as j", [o.email])).rows[0].j;

describe("0652: the email before a renewal", () => {
  it("is owed once per renewal, however often Stripe repeats itself, with the renewal as its date", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    expect(await Promise.all([1, 2, 3].map(() => owe(o, at)))).toEqual([true, true, true]);
    expect(await due(o)).toEqual([{ kind: "renewal", subscription_id: o.subscription, customer_id: o.customer, recipient: o.email, deadline: new Date(at) }]);
    expect(await owe(o, inDays(37))).toBe(true);
    expect(await due(o)).toHaveLength(2);
  });

  it("goes through the same claim, last check and finish as every other owner email, once", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    await owe(o, at);
    const notice = await claim(o);
    expect(notice).toMatchObject({ kind: "renewal", subscription_id: o.subscription, plan: "solo", studio_id: expect.any(String) });
    expect(await claim(o)).toBeNull();
    expect((await adminQuery("select public.authorize_hone_subscription_notice($1,$2,$3,$4,$5) as r",
      [notice.id, notice.lease, o.email, "a".repeat(64), notice.deadline])).rows[0].r).toBe(true);
    expect((await adminQuery("select public.finish_hone_subscription_notice($1,$2) as r", [notice.id, notice.lease])).rows[0].r).toBe(true);
    expect(await owe(o, at)).toBe(true);
    expect(await due(o)).toEqual([]);
  });

  it("is not owed for another subscription or a canceled one, and is dropped when the renewal passed or the end is set", async () => {
    const [late, ending, ended] = [await paidOwner(), await paidOwner(), await paidOwner()];
    expect(await owe(late, inDays(7), "sub_other")).toBe(false);
    await owe(late, inDays(-1));
    await owe(ending, inDays(7));
    await adminQuery("update public.hone_signup_attempts set cancel_at=$2 where id=$1", [ending.attempt, inDays(7)]);
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [ended.subscription, ended.customer, ended.attempt, ended.user]);
    expect(await owe(ended, inDays(7))).toBe(false);
    for (const o of [late, ending, ended]) expect((await due(o)).filter((r) => r.kind === "renewal")).toEqual([]);
  });

  it("only the server calls the command", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.owe_hone_renewal_notice($1,'sub',now())", [randomUUID()]))).rejects.toThrow(/permission denied/);
    }
    expect((await asRole("service_role", (q) => q("select public.owe_hone_renewal_notice($1,'sub',now()) as r", [randomUUID()]))).rows[0].r).toBe(false);
  });

  it("the way back is refused while a renewal email is saved; without one, down then up gives the same list, rules and command", async () => {
    const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
    const UP = inTransaction("supabase/migrations/0652_billing_emails_at_once.sql");
    const DOWN = inTransaction("supabase/rollbacks/0652_billing_emails_at_once.down.sql");
    // 0656 changed the same list later, so it goes back first and comes again last.
    const LATER = inTransaction("supabase/migrations/0656_price_change_notice.sql");
    const LATER_DOWN = inTransaction("supabase/rollbacks/0656_price_change_notice.down.sql");
    const state = async (q: UserQuery) => ({
      view: (await q("select pg_get_viewdef('public.hone_due_subscription_notices'::regclass) as v")).rows[0].v,
      viewGrants: (await q("select grantee, privilege_type from information_schema.role_table_grants where table_schema='public' and table_name='hone_due_subscription_notices' order by 1,2")).rows,
      rules: (await q("select conname, pg_get_constraintdef(oid) as rule from pg_constraint where conrelid='public.hone_subscription_notices'::regclass order by 1")).rows,
      commands: (await q("select md5(pg_get_functiondef(oid)) as body, proacl::text as grants from pg_proc where pronamespace='public'::regnamespace and proname in ('owe_hone_renewal_notice','claim_hone_purchase_notice','hone_billing_invoice_known') order by proname")).rows,
    });
    await owe(await paidOwner(), inDays(7));
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      await q("savepoint before_down");
      await expect(q(DOWN)).rejects.toThrow(/a renewal email is saved/);
      await q("rollback to savepoint before_down");
      await q("delete from public.hone_subscription_notices where kind in ('renewal','price_change')");
      const before = await state(q);
      await q(LATER_DOWN);
      await q(DOWN);
      const down = await state(q);
      expect(down.commands).toEqual([]);
      expect(down.view).not.toContain("'renewal'");
      expect(down.viewGrants).toEqual(before.viewGrants);
      await q(UP);
      await q(LATER);
      expect(await state(q)).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});

describe("0652: the emails of one purchase", () => {
  const claimOf = async (o: Owner, recipient: string | null = null) =>
    (await adminQuery("select public.claim_hone_purchase_notice($1,$2) as j", [o.attempt, recipient])).rows[0].j;

  it("gives only the waiting emails of that purchase, and only to the test inbox when one is named", async () => {
    const [o, other] = [await paidOwner(), await paidOwner()];
    for (const one of [o, other]) await owe(one, inDays(7));
    expect(await claimOf(o, other.email)).toBeNull();
    expect(await claimOf(o, o.email.toUpperCase())).toMatchObject({ kind: "renewal", recipient: o.email, lease: expect.any(String) });
    expect(await claimOf(o)).toBeNull();
    expect(await claimOf(other)).toMatchObject({ recipient: other.email });
  });

  it("the webhook and the job asking at the same moment get one email between them", async () => {
    const o = await paidOwner();
    await owe(o, inDays(7));
    const got = await Promise.all([claimOf(o), claim(o), claimOf(o), claim(o)]);
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  it("an email that was not sent stays waiting, and the job gets it after five minutes", async () => {
    const o = await paidOwner();
    await owe(o, inDays(7));
    const first = await claimOf(o);
    expect(await claim(o)).toBeNull();
    await adminQuery("update public.hone_subscription_notices set retry_at=now() where id=$1", [first.id]);
    expect(await claim(o)).toMatchObject({ id: first.id });
  });

  it("knows an invoice once it was carried out, and no other", async () => {
    const [o, other] = [await paidOwner(), await paidOwner()];
    const known = async (of: Owner, invoice: string, failed = false) =>
      (await adminQuery("select public.hone_billing_invoice_known($1,$2,$3) as r", [of.attempt, invoice, failed])).rows[0].r;
    const first = "in_" + o.user;
    expect([await known(o, first), await known(other, first), await known(o, "in_other")]).toEqual([true, false, false]);
    const failed = "in_failed_" + o.user;
    expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'renewal_failed',now()) as r",
      ["evt_f_" + o.user, o.attempt, o.user, o.customer, o.subscription, failed])).rows[0].r).toBe("recorded");
    expect([await known(o, failed, true), await known(o, failed)]).toEqual([true, false]);
  });

  it("only the server calls the two commands", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.claim_hone_purchase_notice($1,null)", [randomUUID()]))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q("select public.hone_billing_invoice_known($1,'in',false)", [randomUUID()]))).rejects.toThrow(/permission denied/);
    }
    expect((await asRole("service_role", (q) => q("select public.claim_hone_purchase_notice($1,null) as r", [randomUUID()]))).rows[0].r).toBeNull();
  });
});
