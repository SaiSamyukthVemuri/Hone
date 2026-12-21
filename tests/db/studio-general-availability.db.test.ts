import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, expect, it } from "vitest";
import { adminTx, closePool, type UserQuery } from "./helpers/harness";

const body = (file: string) => readFileSync(file, "utf8").replace(/^begin;$/m, "").replace(/commit;\s*$/, "");
const up = body("supabase/migrations/0575_studio_general_availability.sql");
const down = body("supabase/rollbacks/0575_studio_general_availability.down.sql");
const keys = ["charting_new_view_xcell", "machine_switches", "studio_taxes"];
afterAll(closePool);

async function beforeGraduation(q: UserQuery) {
  await q("update public.platform_rollouts set mode = case when key = 'studio_taxes' then 'all' else 'pilot' end where key = any($1)", [keys]);
  await q(`alter table public.platform_rollouts add constraint platform_rollouts_machine_switches_mode_check
    check (key <> 'machine_switches' or mode in ('off','pilot'))`);
}

async function studio(q: UserQuery) {
  const id = randomUUID();
  await q("insert into public.studios(id,name,owner_email) values ($1,'Synthetic studio',$2)", [id, id + "@example.test"]);
  return id;
}

async function collectingStudio(q: UserQuery) {
  const id = await studio(q);
  const owner = randomUUID();
  await q("insert into auth.users(id,email) values ($1,$2)", [owner, owner + "@example.test"]);
  await q(`insert into public.practitioners(id,studio_id,user_id,display_name,email,role,active)
    values ($1,$2,$1,'Owner',$3,'owner',true)`, [owner, id, owner + "@example.test"]);
  await q(`insert into public.studio_tax_settings(studio_id, version, created_by_kind, created_by_practitioner_id,
    effective_from, tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by, rules_confirmed_on,
    rules_reference, rules_recorded_by_user_id, collection, collection_confirmed_by_practitioner_id, collection_confirmed_at)
    values ($1,1,'owner',$2,current_date,'visit_date',false,false,'Owner',current_date,'Synthetic',$2,'on',$2,now())`, [id, owner]);
  return id;
}

it("graduates existing pilots, nonmembers and future studios without creating equipment or changing owner decisions", async () => {
  await adminTx(async q => {
    await q("savepoint fixture");
    await beforeGraduation(q);
    const pilot = await collectingStudio(q);
    const existing = await studio(q);
    await q("insert into public.platform_rollout_studios(rollout_key,studio_id) values ('machine_switches',$1)", [pilot]);
    await q("update public.studio_machine_models set enabled=true where studio_id=$1 and model_id='dectro-apilus:xcell-pro'", [pilot]);
    await q("update public.studio_machine_default set model_id='dectro-apilus:xcell-pro' where studio_id=$1", [pilot]);
    await q("update public.studio_machine_models set enabled=false where studio_id=$1 and model_id='dectro-apilus:xcell-pur'", [pilot]);
    const unchanged = async () => (await q(`
      select (select jsonb_agg(r order by key) from public.platform_rollouts r where key not in ('machine_switches','charting_new_view_xcell')) as unrelated_and_tax,
             (select jsonb_agg(m order by model_id) from public.studio_machine_models m where studio_id=$1) as choices,
             (select to_jsonb(d) from public.studio_machine_default d where studio_id=$1) as machine_default,
             (select to_jsonb(t) from public.studio_tax_settings t where studio_id=$1) as tax_settings`, [pilot])).rows[0];
    const before = await unchanged();
    await q(up);
    await q(up); // A retry retains the original recovery receipt.
    const future = await studio(q);
    for (const id of [pilot, existing, future]) {
      const result = await q(`select public.platform_rollout_enabled_for(k,$1) as available,
        public.studio_tax_active($1) as collecting,
        exists(select 1 from public.studio_machines where studio_id=$1 and not is_unspecified) as has_unit
        from unnest($2::text[]) k`, [id, keys]);
      expect(result.rows).toEqual(keys.map(() => ({ available: true, collecting: id === pilot, has_unit: false })));
    }
    expect(await unchanged()).toEqual(before);
    await q(down);
    await q(down);
    expect((await q("select public.platform_rollout_enabled_for('machine_switches',$1) as pilot, public.platform_rollout_enabled_for('machine_switches',$2) as other", [pilot, existing])).rows[0])
      .toEqual({ pilot: true, other: false });
    expect(await unchanged()).toEqual(before);
    await q(up);
    expect((await q("select mode from public.platform_rollouts where key=any($1)", [keys])).rows).toEqual(keys.map(() => ({ mode: "all" })));
    await q("rollback to savepoint fixture");
  });
});

it("refuses to revive dormant tax collection", async () => {
  await expect(adminTx(async q => {
    await beforeGraduation(q);
    await collectingStudio(q);
    await q("update public.platform_rollouts set mode='off' where key='studio_taxes'");
    await q(up);
  })).rejects.toThrow(/review tax collection/);
});

it("refuses rollback if OPS changed a mode after graduation", async () => {
  await expect(adminTx(async q => {
    await beforeGraduation(q);
    await q(up);
    await q("select public.set_platform_rollout_mode('machine_switches','off',$1,'ops@example.test')", [randomUUID()]);
    await q(up);
    expect((await q("select mode from public.platform_rollouts where key='machine_switches'")).rows[0].mode).toBe("off");
    await q(down);
  })).rejects.toThrow(/changed mode for machine_switches/);
});
