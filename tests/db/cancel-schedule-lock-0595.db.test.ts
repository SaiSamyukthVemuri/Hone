// 0595: an update for the ENDED subscription that meets a restart in the database never lands on the new subscription.
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, resolveLocalDbUrl, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

const recordSql = "select public.record_hone_cancel_schedule($1,$2,$3,$4,$5,$6) as ok";

const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const END = () => new Date(Date.now() + 20 * 86400_000).toISOString();
type Owner = { user: string; attempt: string; customer: string; ended: string; studio: string };
const record = async (o: Owner, sub: string, end: string | null, when: string) =>
  (await adminQuery(recordSql, [sub, o.customer, o.attempt, o.user, end, when])).rows[0].ok as boolean;
const state = async (o: Owner) => (await adminQuery("select subscription_id, cancel_at, cancel_schedule_id from public.hone_signup_attempts where id=$1", [o.attempt])).rows[0];
const cancelEmails = async (o: Owner) => (await adminQuery(`select
  (select count(*)::int from public.hone_subscription_notices where attempt_id=$1 and kind='cancel_scheduled') as written,
  (select count(*)::int from public.hone_due_subscription_notices d join public.hone_subscription_notices n on n.id=d.id
    where n.attempt_id=$1 and d.kind='cancel_scheduled') as due`, [o.attempt])).rows[0];
const restartSql = "select public.apply_hone_restart_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now(),$7) as r";

async function paidOwner(): Promise<Owner> {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Example studio','Test owner','US') as a", [user])).rows[0].a.id as string;
  const customer = "cus_" + randomUUID(), ended = "sub_" + randomUUID();
  expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + randomUUID(), attempt, user, customer, ended, "in_" + randomUUID()])).rows[0].r).toBe("provisioned");
  const studio = (await adminQuery("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).rows[0].studio_id as string;
  return { user, attempt, customer, ended, studio };
}

async function endedOwnerWithRestart() {
  const o = await paidOwner();
  await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.ended, o.customer, o.attempt, o.user]);
  const restart = (await adminQuery("select public.claim_hone_restart($1,$2,null) as r", [o.studio, o.user])).rows[0].r.id as string;
  return { ...o, restart };
}

describe("0595: the end date of an ended subscription and a restart at the same moment", () => {
  it("waits for the restart, then refuses: no end date and no cancellation email on the new subscription", async () => {
    const o = await endedOwnerWithRestart();
    const renewed = "sub_" + randomUUID();
    const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 2 });
    const restarting = await pool.connect(), late = await pool.connect();
    try {
      await restarting.query("begin");
      expect((await restarting.query("select public.apply_hone_restart_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now(),$7) as r",
        ["evt_" + randomUUID(), o.attempt, o.user, o.customer, renewed, "in_" + randomUUID(), o.restart])).rows[0].r).toBe("restarted");
      const pid = (await late.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const end = new Date(Date.now() + 20 * 86400_000).toISOString();
      const answer = late.query(recordSql, [o.ended, o.customer, o.attempt, o.user, end, new Date().toISOString()]);
      await expect.poll(async () => (await adminQuery("select cardinality(pg_blocking_pids($1)) as n", [pid])).rows[0].n, { timeout: 10_000 })
        .toBeGreaterThan(0);
      await restarting.query("commit");
      expect((await answer).rows[0].ok).toBe(false);
      expect((await adminQuery("select subscription_id, cancel_at, cancel_schedule_id from public.hone_signup_attempts where id=$1", [o.attempt])).rows[0])
        .toEqual({ subscription_id: renewed, cancel_at: null, cancel_schedule_id: null });
      expect((await adminQuery("select count(*)::int as n from public.hone_subscription_notices where attempt_id=$1 and kind='cancel_scheduled'",
        [o.attempt])).rows[0].n).toBe(0);
      // The new subscription's own state is still recorded.
      expect((await adminQuery(recordSql, [renewed, o.customer, o.attempt, o.user, end, new Date().toISOString()])).rows[0].ok).toBe(true);
    } finally {
      await restarting.query("rollback").catch(() => undefined);
      restarting.release();
      late.release();
      await pool.end();
    }
  });

  it("refuses an old event before and after the restart, and keeps the new subscription free of it", async () => {
    const o = await endedOwnerWithRestart();
    expect(await record(o, o.ended, END(), at(0))).toBe(false);
    const renewed = "sub_" + randomUUID();
    expect((await adminQuery(restartSql, ["evt_" + randomUUID(), o.attempt, o.user, o.customer, renewed, "in_" + randomUUID(), o.restart])).rows[0].r).toBe("restarted");
    for (const when of [at(-60), at(0), at(60)]) expect(await record(o, o.ended, END(), when)).toBe(false);
    expect(await state(o)).toEqual({ subscription_id: renewed, cancel_at: null, cancel_schedule_id: null });
    expect(await cancelEmails(o)).toEqual({ written: 0, due: 0 });
  });

  it("drops the email of a cancellation that was still unsent when the subscription ended and restarted", async () => {
    const o = await paidOwner();
    expect(await record(o, o.ended, END(), at(-5))).toBe(true);
    expect(await cancelEmails(o)).toEqual({ written: 1, due: 1 });
    await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.ended, o.customer, o.attempt, o.user]);
    expect((await cancelEmails(o)).due).toBe(0);
    const restart = (await adminQuery("select public.claim_hone_restart($1,$2,null) as r", [o.studio, o.user])).rows[0].r.id as string;
    await adminQuery(restartSql, ["evt_" + randomUUID(), o.attempt, o.user, o.customer, "sub_" + randomUUID(), "in_" + randomUUID(), restart]);
    expect((await cancelEmails(o)).due).toBe(0);
  });

  it("writes one email for a repeated event, and an older event after an undo brings nothing back", async () => {
    const o = await paidOwner();
    const end = END(), first = at(-10);
    for (let i = 0; i < 3; i++) expect(await record(o, o.ended, end, first)).toBe(true);
    expect(await cancelEmails(o)).toEqual({ written: 1, due: 1 });
    expect(await record(o, o.ended, null, at(-5))).toBe(true);
    expect((await cancelEmails(o)).due).toBe(0);
    expect(await record(o, o.ended, end, first)).toBe(false);
    expect((await state(o)).cancel_at).toBeNull();
    expect(await cancelEmails(o)).toEqual({ written: 1, due: 0 });
  });

  it("an owner's own cancellation that Stripe answers during a restart finds nothing to settle", async () => {
    const o = await paidOwner();
    const change = randomUUID(), renewed = "sub_" + randomUUID();
    await adminQuery("update public.hone_signup_attempts set change_id=$2, change_target='cancel', retry_change_at=now() where id=$1", [o.attempt, change]);
    const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 2 });
    const restarting = await pool.connect(), late = await pool.connect();
    try {
      await restarting.query("begin");
      await restarting.query("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [o.ended, o.customer, o.attempt, o.user]);
      const restart = (await restarting.query("select public.claim_hone_restart($1,$2,null) as r", [o.studio, o.user])).rows[0].r.id as string;
      expect((await restarting.query(restartSql, ["evt_" + randomUUID(), o.attempt, o.user, o.customer, renewed, "in_" + randomUUID(), restart])).rows[0].r).toBe("restarted");
      const pid = (await late.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const answer = late.query("select public.finish_hone_cancel_change($1,true,$2,$3) as ok", [change, END(), at(0)]);
      await expect.poll(async () => (await adminQuery("select cardinality(pg_blocking_pids($1)) as n", [pid])).rows[0].n, { timeout: 10_000 }).toBeGreaterThan(0);
      await restarting.query("commit");
      expect((await answer).rows[0].ok).toBe(false);
      expect(await state(o)).toEqual({ subscription_id: renewed, cancel_at: null, cancel_schedule_id: null });
      expect(await cancelEmails(o)).toEqual({ written: 0, due: 0 });
    } finally {
      await restarting.query("rollback").catch(() => undefined);
      restarting.release();
      late.release();
      await pool.end();
    }
  });
});
