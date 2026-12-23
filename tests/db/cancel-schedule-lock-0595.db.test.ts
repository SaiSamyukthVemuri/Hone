// 0595: an update for the ENDED subscription that meets a restart in the database never lands on the new subscription.
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, resolveLocalDbUrl, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

const recordSql = "select public.record_hone_cancel_schedule($1,$2,$3,$4,$5,$6) as ok";

async function endedOwnerWithRestart() {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Example studio','Test owner','US') as a", [user])).rows[0].a.id as string;
  const customer = "cus_" + randomUUID(), ended = "sub_" + randomUUID();
  expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + randomUUID(), attempt, user, customer, ended, "in_" + randomUUID()])).rows[0].r).toBe("provisioned");
  const studio = (await adminQuery("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).rows[0].studio_id as string;
  await adminQuery("select public.record_hone_subscription_canceled($1,$2,$3,$4)", [ended, customer, attempt, user]);
  const restart = (await adminQuery("select public.claim_hone_restart($1,$2,null) as r", [studio, user])).rows[0].r.id as string;
  return { user, attempt, customer, ended, restart };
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
});
