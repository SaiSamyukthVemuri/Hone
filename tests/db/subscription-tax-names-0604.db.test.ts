// 0604: a studio that gets a second tax hears about it too. One email for each new tax, also twice for one renewal, and never
// the same tax twice. Nothing of 0602 changes. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, verifyAuthUser, type UserQuery } from "./helpers/harness";

afterAll(closePool);

const [GST, PST, HST] = ["CA/gst", "CA-BC/pst", "CA/hst"];
const inDays = (days: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + days * 86_400_000).toISOString();
const seconds = (at: string) => new Date(at).getTime() / 1000;

async function paidOwner() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Tax studio','Test owner','CA') as a", [user])).rows[0].a.id as string;
  const [customer, subscription] = ["cus_" + user, "sub_" + user];
  expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + user, attempt, user, customer, subscription, "in_" + user])).rows[0].r).toBe("provisioned");
  await adminQuery("update public.hone_subscription_notices set sent_at=now() where attempt_id=$1", [attempt]);
  return { user, email, attempt, customer, subscription };
}
type Owner = Awaited<ReturnType<typeof paidOwner>>;
const owe = async (o: Owner, at: string, taxes: (string | null)[] | null, subscription = o.subscription) =>
  (await adminQuery("select public.owe_hone_tax_start($1,$2,$3,$4) as r", [o.attempt, subscription, at, taxes])).rows[0].r as boolean;
const announced = async (o: Owner, at: string) =>
  ((await adminQuery("select public.hone_taxes_announced($1,$2) as r", [o.attempt, at])).rows[0].r as string[]).sort();
const due = async (o: Owner) => (await adminQuery("select invoice_id from public.hone_due_subscription_notices where recipient=$1 and kind='tax_start' order by 1", [o.email])).rows.map((r) => r.invoice_id);
async function sendNext(o: Owner) {
  const notice = (await adminQuery("select public.claim_hone_subscription_notice($1) as j", [o.email])).rows[0].j;
  expect((await adminQuery("select public.authorize_hone_subscription_notice($1,$2,$3,$4,$5) as r", [notice.id, notice.lease, o.email, "a".repeat(64), notice.deadline])).rows[0].r).toBe(true);
  expect((await adminQuery("select public.finish_hone_subscription_notice($1,$2) as r", [notice.id, notice.lease])).rows[0].r).toBe(true);
  return notice.invoice_id as string;
}

describe("0604: the taxes an owner email speaks of", () => {
  it("a second tax for the same renewal gets its own email, also after the first one was sent, and each only once", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    const [first, second] = [`renewal:${seconds(at)}:${GST}`, `renewal:${seconds(at)}:${PST}`];
    expect(await owe(o, at, [GST])).toBe(true);
    expect([await sendNext(o), await announced(o, at)]).toEqual([first, [GST]]);
    for (let repeated = 0; repeated < 3; repeated += 1) expect(await owe(o, at, [GST, PST])).toBe(true);
    expect([await due(o), await announced(o, at)]).toEqual([[second], [GST]]);
    expect(await sendNext(o)).toBe(second);
    for (const taxes of [[PST], [GST], [PST, GST]]) expect(await owe(o, at, taxes)).toBe(true);
    expect([await due(o), await announced(o, at)]).toEqual([[], [PST, GST].sort()]);
  });

  it("two taxes that start together share one email, in any order, and the next renewal is another matter", async () => {
    const o = await paidOwner();
    const [at, next] = [inDays(7), inDays(37)];
    for (const taxes of [[GST, PST], [PST, GST], [PST, GST, PST]]) expect(await owe(o, at, taxes)).toBe(true);
    const rows = await due(o);
    expect(rows.map((id) => id.split(":")[2].split(",").sort())).toEqual([[PST, GST].sort()]);
    expect(await owe(o, next, [GST])).toBe(true);
    expect(await due(o)).toHaveLength(2);
  });

  it("messages at the same moment owe each tax once", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    expect(await Promise.all([[GST], [GST, PST], [PST], [PST, GST], [GST], [PST]].map((taxes) => owe(o, at, taxes)))).toEqual(Array(6).fill(true));
    expect((await due(o)).flatMap((id) => id.split(":")[2].split(",")).sort()).toEqual([PST, GST].sort());
  });

  it("is not owed for another subscription or a canceled one, and a tax without a place or a type is refused", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    expect(await owe(o, at, [HST], "sub_other")).toBe(false);
    for (const taxes of [null, [], [null], ["gst"], ["CA/gst,CA-BC/pst"], ["CA:gst"], [GST, "x"]]) await expect(owe(o, at, taxes)).rejects.toThrow(/its place and its type/);
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.subscription, o.customer, o.attempt, o.user]);
    expect([await owe(o, at, [HST]), await due(o)]).toEqual([false, []]);
  });

  it("an email from 0602's command names no tax, so it counts for none, and that command works as before beside this one", async () => {
    const o = await paidOwner();
    const at = inDays(7);
    const old = () => adminQuery("select public.owe_hone_tax_notice($1,$2,'tax_start',$3) as r", [o.attempt, o.subscription, at]).then(({ rows }) => rows[0].r);
    const wasSent = () => adminQuery("select public.hone_tax_start_was_sent($1,$2) as r", [o.attempt, at]).then(({ rows }) => rows[0].r);
    expect([await old(), await old(), await wasSent()]).toEqual([true, true, false]);
    expect(await sendNext(o)).toBe("renewal:" + seconds(at));
    expect([await wasSent(), await announced(o, at)]).toEqual([true, []]);
    expect(await owe(o, at, [HST])).toBe(true);
    expect(await due(o)).toEqual([`renewal:${seconds(at)}:${HST}`]);
  });

  it("only the server calls the two commands", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.owe_hone_tax_start($1,'sub',now(),'{CA/gst}')", [randomUUID()]))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q("select public.hone_taxes_announced($1,now())", [randomUUID()]))).rejects.toThrow(/permission denied/);
    }
    const o = await paidOwner();
    const { rows } = await asRole("service_role", (q) => q("select public.owe_hone_tax_start($1,$2,$3,$4) as owed, public.hone_taxes_announced($1,$3) as told", [o.attempt, o.subscription, inDays(7), [HST]]));
    expect(rows).toEqual([{ owed: true, told: [] }]);
  });

  it("the way back removes the two commands and nothing else, keeps a saved email, and up again gives the same", async () => {
    const inTransaction = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
    const UP = inTransaction("supabase/migrations/0604_tax_start_names_its_taxes.sql");
    const DOWN = inTransaction("supabase/rollbacks/0604_tax_start_names_its_taxes.down.sql");
    const state = async (q: UserQuery) => ({
      commands: (await q("select oid::regprocedure::text as name, md5(pg_get_functiondef(oid)) as body, proacl::text as grants from pg_proc where pronamespace='public'::regnamespace and prokind='f' order by 1")).rows,
      relations: (await q("select relname, relacl::text as grants, relrowsecurity, case when relkind='v' then md5(pg_get_viewdef(oid)) end as view from pg_class where relnamespace='public'::regnamespace order by 1")).rows,
      columns: (await q("select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' order by 1,2")).rows,
      rules: (await q("select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as rule from pg_constraint where connamespace='public'::regnamespace order by 1,2")).rows,
      triggers: (await q("select tgrelid::regclass::text as t, tgname, pg_get_triggerdef(oid) as def from pg_trigger where not tgisinternal order by 1,2")).rows,
    });
    const o = await paidOwner();
    const at = inDays(7);
    await owe(o, at, [HST]);
    const undone = new Error("undone");
    await expect(adminTx(async (q) => {
      const before = await state(q);
      await q(DOWN);
      const down = await state(q);
      expect(before.commands.filter((one) => !down.commands.some((other) => other.name === one.name)).map((one) => one.name)).toEqual(["hone_taxes_announced(uuid,timestamp with time zone)", "owe_hone_tax_start(uuid,text,timestamp with time zone,text[])"]);
      expect({ ...before, commands: before.commands.filter((one) => !/^(hone_taxes_announced|owe_hone_tax_start)\(/.test(one.name)) }).toEqual(down);
      expect((await q("select invoice_id from public.hone_due_subscription_notices where recipient=$1 and kind='tax_start'", [o.email])).rows).toEqual([{ invoice_id: `renewal:${seconds(at)}:${HST}` }]);
      await q(UP);
      expect(await state(q)).toEqual(before);
      throw undone;
    })).rejects.toBe(undone);
  });
});
