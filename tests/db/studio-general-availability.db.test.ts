import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, expect, it } from "vitest";
import { applyEnabledMachines } from "../../lib/machines/enabled-machines";
import type { StudioDevice } from "../../lib/machines/selection";
import { parseStudioMachineChoices } from "../../lib/machines/studio-machine-settings";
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

const XCELL = "dectro-apilus:xcell-pur";
const SENIOR = "dectro-apilus:senior-3g";
const JUNIOR = "dectro-apilus:junior-3g";

async function person(q: UserQuery, metadata: Record<string, unknown> = {}) {
  const id = randomUUID();
  await q("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)", [id, id + "@example.test", JSON.stringify(metadata)]);
  return id;
}

async function ownedStudio(q: UserQuery, metadata: Record<string, unknown> = {}) {
  const id = await studio(q);
  const owner = await person(q, metadata);
  await q(`insert into public.practitioners(id,studio_id,user_id,display_name,email,role,active)
    values ($1,$2,$1,'Owner',$3,'owner',true)`, [owner, id, owner + "@example.test"]);
  return { id, owner };
}

const register = async (q: UserQuery, studioId: string, profile: string) =>
  (await q(`insert into public.studio_machines(studio_id,machine_profile_id,machine_profile_version,display_name)
    values ($1,$2,$3,$2) returning id`, [studioId, profile, profile === XCELL ? 1 : 3])).rows[0].id as string;

async function signedInAs(q: UserQuery, userId: string, sql: string, params: unknown[] = []) {
  await q("savepoint signed_in");
  try {
    await q("set local role authenticated");
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    return (await q(sql, params)).rows;
  } finally {
    await q("rollback to savepoint signed_in");
  }
}

// What the charting page starts a new area on, from the choices the signed-in owner really reads.
async function startsOn(q: UserQuery, s: { id: string; owner: string }, mostlyOnXcell = false) {
  const settings = parseStudioMachineChoices(await signedInAs(q, s.owner, "select * from public.get_studio_machine_choices()"), s.id);
  const units = (await q("select * from public.studio_machines where studio_id=$1 and retired_at is null and not is_unspecified", [s.id])).rows;
  const devices: StudioDevice[] = units.map(u => ({ deviceId: u.id, studioId: s.id, profileId: u.machine_profile_id,
    profileVersion: u.machine_profile_version, displayName: u.display_name, installedOptions: [], retiredAt: null }));
  const start = applyEnabledMachines({ settings, creating: true, devices, legacyOffered: settings?.enabled.includes(XCELL) ?? false,
    xcell: devices.some(d => d.profileId === XCELL) ? "owned" : "none", mostlyOnXcell, unreadable: false, remembered: null,
    suggestedMachine: null, clientLastMachine: null, isSelectable: () => true });
  return { settings, legacyOffered: start.legacyOffered, machine: start.defaultMachine };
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

it("changes no stored choice, tax row, view choice or past chart in any studio", async () => {
  await adminTx(async q => {
    await q("savepoint fixture");
    await beforeGraduation(q);
    await collectingStudio(q);
    const xcellOff = await ownedStudio(q, { charting_view: "current" });
    await register(q, xcellOff.id, SENIOR);
    await q("update public.studio_machine_default set model_id=$2 where studio_id=$1", [xcellOff.id, SENIOR]);
    await q("update public.studio_machine_models set enabled=false where studio_id=$1 and model_id=$2", [xcellOff.id, XCELL]);
    const untouched = await ownedStudio(q, { charting_view: "new" });
    for (const s of [xcellOff, untouched]) {
      const [client, session, block] = [randomUUID(), randomUUID(), randomUUID()];
      await q("insert into public.clients(id,studio_id,name) values ($1,$2,'Synthetic client')", [client, s.id]);
      await q("insert into public.sessions(id,studio_id,client_id,practitioner_id,modality) values ($1,$2,$3,$4,'electrolysis')", [session, s.id, client, s.owner]);
      await q("insert into public.session_blocks(id,studio_id,session_id,machine_profile_id,mode) values ($1,$2,$3,'dectro-apilus:xcell','thermo')", [block, s.id, session]);
      await q("insert into public.electrolysis_entries(session_id,block_id,area,mode,thermolysis_intensity_percent) values ($1,$2,'Upper lip','thermo',40)", [session, block]);
    }
    const tables = ["public.studios", "public.practitioners", "public.studio_machines", "public.studio_machine_models", "public.studio_machine_default",
      "public.studio_machine_setting_events", "public.platform_rollout_studios", "public.studio_tax_settings", "public.studio_taxes", "public.studio_tax_services",
      "public.sessions", "public.session_blocks", "public.electrolysis_entries", "public.treatment_setup_readings", "auth.users"];
    const saved = async () => {
      const out: Record<string, unknown> = {};
      for (const t of tables) out[t] = (await q(`select count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest from ${t} t`)).rows[0];
      return out;
    };
    const before = await saved();
    for (const t of ["auth.users", "public.studio_tax_settings", "public.electrolysis_entries"]) expect((before[t] as { n: number }).n, t).toBeGreaterThan(0);
    await q(up);
    expect(await saved(), "after 0575").toEqual(before);
    const off = await startsOn(q, xcellOff);
    expect([off.settings?.enabled, off.settings?.defaultModel, off.legacyOffered], "xCell stays off where the owner turned it off").toEqual([[SENIOR], SENIOR, false]);
    await q(down);
    expect(await saved(), "after the rollback").toEqual(before);
    await q("rollback to savepoint fixture");
  });
});

it("a studio that never opened Settings starts a new area on the machine it has, not on the stored xCell default", async () => {
  await adminTx(async q => {
    await q("savepoint fixture");
    await beforeGraduation(q);
    const make = async (...profiles: string[]) => {
      const s = await ownedStudio(q);
      const units: string[] = [];
      for (const p of profiles) units.push(await register(q, s.id, p));
      return { ...s, units };
    };
    const existing = { senior: await make(SENIOR), junior: await make(JUNIOR), both: await make(SENIOR, JUNIOR), none: await make(), xcell: await make(XCELL, SENIOR) };
    expect((await startsOn(q, existing.senior)).settings, "outside the pilot, before 0575").toBeNull();
    await q(up);
    const future = { senior: await make(SENIOR), junior: await make(JUNIOR), both: await make(SENIOR, JUNIOR), none: await make(), xcell: await make(XCELL, SENIOR) };
    for (const [when, s] of Object.entries({ existing, future })) {
      const senior = await startsOn(q, s.senior);
      expect([senior.settings?.enabled, senior.settings?.defaultModel], `${when}: xCell is available and still the stored default`).toEqual([[XCELL, SENIOR], XCELL]);
      expect(senior.machine, `${when}: Senior only`).toEqual({ kind: "native", deviceId: s.senior.units[0] });
      expect((await startsOn(q, s.junior)).machine, `${when}: Junior only`).toEqual({ kind: "native", deviceId: s.junior.units[0] });
      expect((await startsOn(q, s.both)).machine, `${when}: Senior and Junior, the practitioner chooses`).toBeNull();
      expect((await startsOn(q, s.none)).machine, `${when}: no registered unit, so the studio starts on its xCell Pur`).toEqual({ kind: "legacy" });
      expect((await startsOn(q, s.xcell)).machine, `${when}: a registered xCell beside a Senior, nobody chose the stored default, so the practitioner chooses`).toBeNull();
      expect((await startsOn(q, s.xcell, true)).machine, `${when}: the same studio when it mostly charts on the xCell`).toEqual({ kind: "legacy" });
    }
    await q("rollback to savepoint fixture");
  });
});

it("a receptionist gains neither the machine settings nor the tax settings", async () => {
  await adminTx(async q => {
    await q("savepoint fixture");
    await beforeGraduation(q);
    const s = await ownedStudio(q);
    const desk = await person(q);
    // A fixture row: production also carries the front desk seat gate of 0390. This file is about settings, not seats, so the seat triggers are skipped here.
    await q("set local session_replication_role = replica");
    await q("insert into public.studio_receptionists(studio_id,user_id,display_name,active) values ($1,$2,'Synthetic desk',true)", [s.id, desk]);
    await q("set local session_replication_role = origin");
    await q(up);
    expect(await signedInAs(q, s.owner, "select * from public.get_studio_machine_choices()"), "control: the owner reads them").toHaveLength(4);
    expect(await signedInAs(q, desk, "select * from public.get_studio_machine_choices()")).toEqual([]);
    await expect(signedInAs(q, desk, "select public.set_studio_machine_model($1,$2,false)", [s.id, XCELL])).rejects.toThrow("Not available.");
    await expect(signedInAs(q, desk, "select public.set_studio_machine_default($1,$2)", [s.id, SENIOR])).rejects.toThrow("Not available.");
    const taxOn = "select * from public.confirm_studio_tax_collection($1,0,null,true)";
    const refused = await signedInAs(q, desk, taxOn, [s.id]).then(rows => rows[0]?.result, (e: Error) => e.message);
    expect(refused).not.toBe("on");
    expect((await q("select count(*)::int as n from public.studio_tax_settings where studio_id=$1", [s.id])).rows[0].n).toBe(0);
    expect(await signedInAs(q, desk, "select id from public.studio_tax_settings")).toEqual([]);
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
