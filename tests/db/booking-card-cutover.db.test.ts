import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminTx, closePool } from "./helpers/harness";

// The review branch lacks the cutover file. Exercise the exact already
// published script in the rollback-only local transaction below.
const sql = execFileSync("git", ["show", "b009b25db8e46f985811fec44ece15bc419985f1:scripts/ops/booking-card-cutover.sql"], { encoding: "utf8" });
expect(createHash("sha256").update(sql).digest("hex")).toBe("033251c00e0367f687f40e2adf4f45ba634906d7197fdb6ead84eb531116ee70");
afterAll(closePool);

function insideTransaction(file: string) {
  const script = readFileSync(file, "utf8");
  expect(script.match(/^(?:begin|commit);$/gmi)).toEqual(["begin;", "commit;"]);
  return script.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
}

const down = () => insideTransaction("supabase/rollbacks/0571_all_booking_cards.down.sql");

it("reverses and restores the local card migrations without enrolling a studio or broadening access", async () => {
  const rollback = new Error("discard local card rehearsal");
  await expect(adminTx(async q => {
    const snapshot = async () => (await q(`
      select md5(p.prosrc) as policy,
        (select count(*)::int from public.studios where booking_all_card_mode is not null) as enrolled,
        (select count(*)::int from pg_trigger where tgrelid='public.appointments'::regclass
          and tgname='appointments_require_new_booking_card' and tgenabled='O') as guards,
        has_function_privilege('authenticated','public.all_booking_card_ready(uuid,uuid)','execute') as exposed,
        has_function_privilege('service_role','public.all_booking_card_ready(uuid,uuid)','execute') as server,
        (select relrowsecurity from pg_class where oid='booking_card_internal.desk_proofs'::regclass) as protected
      from pg_proc p where p.oid='public.booking_card_requirement_met(uuid,uuid,uuid)'::regprocedure
    `)).rows;
    const before = await snapshot();
    expect(before).toEqual([{ policy: "333c319b57357510c5bda2869ce195ed", enrolled: 0, guards: 1, exposed: false, server: true, protected: true }]);
    await q(insideTransaction("supabase/rollbacks/0572_disabled_hold_card_policy.down.sql"));
    await q(down());
    expect((await q(`
      select md5(prosrc) as policy, to_regnamespace('booking_card_internal') as proofs,
        to_regprocedure('public.all_booking_card_ready(uuid,uuid)') as reader
      from pg_proc where oid='public.booking_card_requirement_met(uuid,uuid,uuid)'::regprocedure
    `)).rows).toEqual([{ policy: "9f8b944580cf585e524bdf5735d58f11", proofs: null, reader: null }]);
    await q(insideTransaction("supabase/migrations/0571_all_booking_cards.sql"));
    await q(insideTransaction("supabase/migrations/0572_disabled_hold_card_policy.sql"));
    expect(await snapshot()).toEqual(before);
    throw rollback;
  })).rejects.toBe(rollback);
});

it("enrolls ready studios only, then automatically enrolls existing and new studios on readiness", async () => {
  const rollback = new Error("discard synthetic cutover and fixtures");
  await expect(adminTx(async q => {
    const create = async () => {
      const id = randomUUID();
      await q(`insert into public.studios(id,name,owner_email,booking_steps_v6_enabled)
        values ($1,'Test onboarding',$2,true)`, [id, id + "@example.invalid"]);
      return id;
    };
    const mode = async (id: string) => (await q(
      "select booking_all_card_mode,booking_card_policy from public.studios where id=$1", [id],
    )).rows[0];
    const account = async (id: string, country: "CA" | "US", live = false) => {
      await q(`insert into public.studio_payment_settings
        (studio_id,stripe_account_id,stripe_account_status,stripe_charges_enabled,stripe_payouts_enabled,stripe_livemode,stripe_platform)
        values ($1,$2,'enabled',true,true,$3,$4)`, [id, "acct_" + id.replaceAll("-", ""), live, country]);
    };
    const jurisdiction = async (id: string, country: "CA" | "US") => {
      await q(`insert into public.studio_payment_jurisdictions
        (studio_id,payment_country,payment_currency,source,verification_reference)
        values ($1,$2,$3,'operator','synthetic')`, [id, country, country === "CA" ? "cad" : "usd"]);
    };
    const terms = async (id: string) => {
      await q(`insert into public.consent_form_templates (studio_id,title,body,form_type,version,status,is_live)
        values ($1,'Test','Body','card_authorization',1,'active',true)`, [id]);
    };
    const ready = await create();
    const pending = await create();
    const otherMode = await create();
    for (const id of [ready, pending, otherMode]) {
      await terms(id);
      await account(id, "CA", id === otherMode);
      if (id !== pending) await jurisdiction(id, "CA");
    }
    const before = await mode(pending);
    expect(before.booking_all_card_mode).toBeNull();
    await q("set constraints all immediate");
    await q("set local hone.booking_card_target='test'");
    await q("select set_config('hone.booking_card_cohort',$1,true)", [pending]);
    await q("savepoint drift");
    await expect(q(sql)).rejects.toThrow("Ready studio cohort changed or empty");
    await q("rollback to savepoint drift");
    expect(await mode(ready)).toEqual(before);
    await q(`select set_config('hone.booking_card_cohort',string_agg(s.id::text,',' order by s.id),true)
      from public.studios s where public.booking_card_eligible(s,'test')`);
    await q(sql);
    const enforced = { booking_all_card_mode: "test", booking_card_policy: "required" };
    expect(await mode(ready)).toEqual(enforced);
    expect(await mode(pending)).toEqual(before);
    expect(await mode(otherMode)).toEqual(before);
    await q("set constraints all deferred");
    await jurisdiction(pending, "CA");
    const fresh = await create();
    await jurisdiction(fresh, "US");
    await account(fresh, "US");
    await q("set constraints all immediate");
    expect(await mode(pending)).toEqual(enforced);
    expect(await mode(fresh)).toEqual(before);
    await terms(fresh);
    expect(await mode(fresh)).toEqual(enforced);
    expect(await mode(otherMode)).toEqual(before);
    await q("savepoint reversal");
    await expect(q(down())).rejects.toThrow("0571 rollback refused");
    await q("rollback to savepoint reversal");
    expect(await mode(ready)).toEqual(enforced);
    await q("savepoint downgrade");
    await expect(q("update public.studios set booking_card_policy='disabled' where id=$1", [ready]))
      .rejects.toMatchObject({ code: "23514" });
    await q("rollback to savepoint downgrade");
    throw rollback;
  })).rejects.toBe(rollback);
});
