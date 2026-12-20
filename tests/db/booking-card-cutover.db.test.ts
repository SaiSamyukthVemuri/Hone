import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, expect, it } from "vitest";
import { adminTx, closePool } from "./helpers/harness";

const sql = readFileSync("scripts/ops/booking-card-cutover.sql", "utf8");
afterAll(closePool);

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
    await q("savepoint downgrade");
    await expect(q("update public.studios set booking_card_policy='disabled' where id=$1", [ready]))
      .rejects.toMatchObject({ code: "23514" });
    await q("rollback to savepoint downgrade");
    throw rollback;
  })).rejects.toBe(rollback);
});
