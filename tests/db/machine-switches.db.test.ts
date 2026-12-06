import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedSession, seedStudio, type SeededStudio } from "./helpers/harness";
import { blockHoldsLegacyReadings } from "../../lib/sessions/holds-legacy-readings";

// Machine switches (0419): the DB behaviour of the settings tables, the owner commands, the seed, and the amended identity command.
// Synthetic data only. The migration is part of the chain; this suite never replays it.
const SQL_PATH = "supabase/migrations/0419_machine_switches.sql";
const KEY = "charting_new_view_xcell";
const SWITCHES = "machine_switches";
const PUR = "dectro-apilus:xcell-pur";
const PRO = "dectro-apilus:xcell-pro";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const LEGACY = "dectro-apilus:xcell";

let A: SeededStudio; // owner A
let B: SeededStudio; // another studio
let memA: { userId: string; practitionerId: string }; // a practitioner member of A
let recept: string; // a user with no practitioner row (a receptionist has none)
const createdContracts: Array<readonly [string, number, string]> = [];

// "The rollout" in this suite is BOTH keys: the xCell pilot (charting_new_view_xcell, which gates the Pur legacy-mode identity) and the
// switches (machine_switches, off or pilot only, so every studio this suite seeds is put on its pilot list).
const setRollout = async (mode: "off" | "pilot" | "all") => {
  await adminQuery(`update public.platform_rollouts set mode = $1, updated_at = now() where key = $2`, [mode, KEY]);
  await adminQuery(`update public.platform_rollouts set mode = $1, updated_at = now() where key = $2`, [mode === "off" ? "off" : "pilot", SWITCHES]);
};
const onPilot = async (s: SeededStudio): Promise<SeededStudio> => {
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1,$2) on conflict do nothing`, [SWITCHES, s.studioId]);
  return s;
};
const failure = async (p: Promise<unknown>) => {
  try { await p; return null; } catch (e) { return e as { message: string; code?: string }; }
};
const setModel = (user: string, studio: string, model: string, on: boolean) =>
  asUser(user, async (q) => (await q(`select public.set_studio_machine_model($1,$2,$3) as r`, [studio, model, on])).rows[0].r as string);
const setDefault = (user: string, studio: string, model: string | null) =>
  asUser(user, async (q) => (await q(`select public.set_studio_machine_default($1,$2) as r`, [studio, model])).rows[0].r as string);
const choices = (user: string) =>
  asUser(user, async (q) => (await q(`select * from public.get_studio_machine_choices()`)).rows as { studio_id: string; model_id: string; enabled: boolean; is_default: boolean }[]);
const models = async (studio: string) =>
  Object.fromEntries((await adminQuery(`select model_id, enabled from public.studio_machine_models where studio_id=$1`, [studio])).rows.map((r: { model_id: string; enabled: boolean }) => [r.model_id, r.enabled]));
const dflt = async (studio: string) => (await adminQuery(`select model_id from public.studio_machine_default where studio_id=$1`, [studio])).rows[0]?.model_id as string | undefined;
const eventCount = async (studio: string, kind?: string) =>
  Number((await adminQuery(`select count(*)::int n from public.studio_machine_setting_events where studio_id=$1 and ($2::text is null or kind=$2)`, [studio, kind ?? null])).rows[0].n);
const identity = (block: string, studio: string, profile: string | null, unit: string | null, mode: string | null) =>
  adminQuery(`select public.apply_block_machine_identity($1,$2,$3,$4,$5) as r`, [block, studio, profile, unit, mode]);
const blockIdentity = async (block: string) =>
  (await adminQuery(`select machine_profile_id, studio_machine_id, machine_mode_key from public.session_blocks where id=$1`, [block])).rows[0] as { machine_profile_id: string | null; studio_machine_id: string | null; machine_mode_key: string | null };
const setLegacyMode = (block: string) => adminTx(async (q) => { await q(`set local session_replication_role = replica`); await q(`update public.session_blocks set mode = 'thermolysis' where id = $1`, [block]); });
const liveUnits = async (studio: string, profile: string) =>
  (await adminQuery(`select id, display_name, machine_profile_version from public.studio_machines where studio_id=$1 and machine_profile_id=$2 and retired_at is null and not is_unspecified order by created_at, id`, [studio, profile])).rows as { id: string; display_name: string; machine_profile_version: number }[];
// A unit registered directly (as a studio that already had one) has its Senior/Junior model ON, the same rule the seed applies ("on where a live unit
// exists"); xCell Pur is left as the seed set it. A test that needs the model off turns it off explicitly.
const unitOf = async (studio: string, profile: string, version = 1, modelOn = true) => {
  const id = (await adminQuery(`insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,$3,$4) returning id`, [studio, profile, version, `Unit ${randomUUID().slice(0, 8)}`])).rows[0].id as string;
  if (profile !== PUR && modelOn) await adminQuery(`update public.studio_machine_models set enabled = true where studio_id = $1 and model_id = $2`, [studio, profile]);
  return id;
};

// The seed starts xCell Pur ON and the default (24 Nov 2026), so a new studio is already in the state these tests exercise.
const seedOn = async (label: string): Promise<SeededStudio> => onPilot(await seedStudio(label));
// Switching the xCell OFF through the owner command. The default is always an enabled model, so XCell Pro is switched on and made the default
// first, by the tables: it is the inert choice (no unit, and no identity path), so it changes nothing else a test looks at.
const xcellOff = async (S: SeededStudio) => {
  await adminQuery(`update public.studio_machine_models set enabled = true where studio_id = $1 and model_id = $2`, [S.studioId, PRO]);
  await adminQuery(`update public.studio_machine_default set model_id = $2 where studio_id = $1`, [S.studioId, PRO]);
  expect(await setModel(S.userId, S.studioId, PUR, false)).toBe("changed");
};

beforeAll(async () => {
  // The migration is part of the chain: this suite NEVER replays its SQL (a replay would change a catalog that may be measured or sealed).
  const have = await adminQuery(`select to_regprocedure('public.set_studio_machine_model(uuid,text,boolean)') as p`);
  if (!have.rows[0].p) throw new Error("The machine-switches migration is not on this stack. Build a fresh stack from the chain; this suite does not apply it.");
  // Contract rows this suite adds are REMOVED again afterwards (only the ones it created), so a suite that runs after it on the same stack still
  // sees "contract not published" where it expects that.
  for (const [profile, version, mode] of [[PUR, 1, "multiplex"], [SEN, 3, "flash"]] as const) {
    const r = await adminQuery(`insert into public.machine_profile_mode_contract (machine_profile_id, machine_profile_version, mode_key) values ($1,$2,$3) on conflict do nothing returning 1`, [profile, version, mode]);
    if (r.rowCount) createdContracts.push([profile, version, mode]);
  }
  A = await seedOn("sw-a");
  B = await seedOn("sw-b");
  memA = await seedMember(A, "sw-ma");
  recept = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1,$2)`, [recept, `sw-r-${recept.slice(0, 8)}@harness.local`]);
  await setRollout("all");
});

afterAll(async () => {
  for (const [profile, version, mode] of createdContracts) {
    try {
      await adminQuery(`delete from public.machine_profile_mode_contract where machine_profile_id=$1 and machine_profile_version=$2 and mode_key=$3`, [profile, version, mode]);
    } catch {
      // still referenced by a block this suite recorded: leave it (the removal is a courtesy to later suites, not a property under test)
    }
  }
  await setRollout("off");
  await closePool();
});

describe("the seed: once, by a trigger on studios, never re-run", () => {
  it("a studio created by ANY path is seeded with xCell Pur ON and the default, and XCell Pro, Senior and Junior off (no unit yet)", async () => {
    const R = await seedStudio("sw-rawseed");
    expect(await models(R.studioId)).toEqual({ [PUR]: true, [PRO]: false, [SEN]: false, [JUN]: false });
    expect(await dflt(R.studioId)).toBe(PUR);
  });

  it("an EXISTING studio is seeded by the same function: its Senior unit keeps Senior on, xCell Pur stays the default, and a re-run never overwrites an owner's choice", async () => {
    const S = await seedOn("sw-existing");
    await unitOf(S.studioId, SEN, 3);
    // deleting the switch rows cascades the default row (its key points at them)
    await adminQuery(`delete from public.studio_machine_models where studio_id=$1`, [S.studioId]);
    expect(await dflt(S.studioId)).toBeUndefined();
    await adminQuery(`select public.seed_studio_machine_settings($1)`, [S.studioId]);
    expect(await models(S.studioId)).toEqual({ [PUR]: true, [PRO]: false, [SEN]: true, [JUN]: false });
    expect(await dflt(S.studioId), "the existing xCell workflow stays the default (24 Nov decision)").toBe(PUR);
    expect(await setDefault(S.userId, S.studioId, SEN)).toBe("changed");
    expect(await setModel(S.userId, S.studioId, PUR, false)).toBe("changed");
    await adminQuery(`select public.seed_studio_machine_settings($1)`, [S.studioId]);
    expect(await models(S.studioId)).toEqual({ [PUR]: false, [PRO]: false, [SEN]: true, [JUN]: false });
    expect(await dflt(S.studioId)).toBe(SEN);
  });

  it("a studio that ALREADY holds an explicit default keeps it: the seed writes xCell as default only where no default row exists", async () => {
    const S = await seedOn("sw-keepdefault");
    await unitOf(S.studioId, JUN, 3);
    await adminQuery(`delete from public.studio_machine_models where studio_id=$1`, [S.studioId]);
    await adminQuery(`insert into public.studio_machine_models (studio_id, model_id, enabled) values ($1,$2,true),($1,$3,true),($1,$4,false)`, [S.studioId, JUN, SEN, PUR]);
    await adminQuery(`insert into public.studio_machine_default (studio_id, model_id) values ($1,$2)`, [S.studioId, JUN]);
    await adminQuery(`select public.seed_studio_machine_settings($1)`, [S.studioId]);
    expect(await dflt(S.studioId)).toBe(JUN);
    expect(await models(S.studioId)).toEqual({ [PUR]: false, [PRO]: false, [SEN]: true, [JUN]: true });
  });

  it("Senior and Junior are seeded ON exactly where the studio already has a live unit of that model; XCell Pro is seeded OFF everywhere", async () => {
    const S = await seedOn("sw-seedunits");
    await unitOf(S.studioId, SEN, 3);
    const retired = await unitOf(S.studioId, JUN, 3);
    await adminQuery(`update public.studio_machines set retired_at = now() where id = $1`, [retired]);
    await adminQuery(`delete from public.studio_machine_models where studio_id=$1`, [S.studioId]);
    await adminQuery(`select public.seed_studio_machine_settings($1)`, [S.studioId]);
    expect(await models(S.studioId)).toEqual({ [PUR]: true, [PRO]: false, [SEN]: true, [JUN]: false });
  });

  it("the seed never reads or writes a practitioner's own default machine", () => {
    const seedFn = readFileSync(SQL_PATH, "utf8").split("create or replace function public.seed_studio_machine_settings")[1]!.split("end $$;")[0]!;
    expect(seedFn).not.toMatch(/default_machine/);
    expect(seedFn).not.toMatch(/session_blocks|electrolysis_entries|treatment_setup_readings/);
  });

  it("registering a studio's FIRST Senior or Junior unit LATER switches that model on (one event); a second unit never overrides an owner who switched it off; xCell Pur registration changes nothing", async () => {
    const S = await seedOn("sw-register-on");
    expect((await models(S.studioId))[SEN]).toBe(false);
    await unitOf(S.studioId, SEN, 3, false);
    expect((await models(S.studioId))[SEN]).toBe(true);
    expect(await eventCount(S.studioId, "model_set")).toBe(1);
    await setModel(S.userId, S.studioId, SEN, false);
    await unitOf(S.studioId, SEN, 3, false);
    expect((await models(S.studioId))[SEN], "a second unit does not override the owner").toBe(false);
    expect((await models(S.studioId))[JUN]).toBe(false);
    // xCell Pur off needs another default first (the default is always an enabled model)
    expect(await setModel(S.userId, S.studioId, SEN, true)).toBe("changed");
    expect(await setDefault(S.userId, S.studioId, SEN)).toBe("changed");
    expect(await setModel(S.userId, S.studioId, PUR, false)).toBe("changed");
    await unitOf(S.studioId, PUR, 1, false);
    expect((await models(S.studioId))[PUR], "xCell Pur is the owner's switch alone").toBe(false);
  });

  it("SEEDED OFF, the owner explicitly sets OFF (no change): that choice is recorded, so a later registration leaves the model off", async () => {
    const S = await seedOn("sw-explicit-off");
    expect((await models(S.studioId))[SEN]).toBe(false);
    expect(await setModel(S.userId, S.studioId, SEN, false)).toBe("unchanged");
    expect(await eventCount(S.studioId, "model_set"), "the no-op set left its event").toBe(1);
    await unitOf(S.studioId, SEN, 3, false);
    expect((await models(S.studioId))[SEN], "the registration does not switch it on against the owner").toBe(false);
    expect(await eventCount(S.studioId, "model_set")).toBe(1);
    expect(await setModel(S.userId, S.studioId, SEN, false)).toBe("unchanged");
    expect(await eventCount(S.studioId), "a choice is on record: a repeated no-op set adds no event").toBe(1);
  });

  it("RACE: a registration that overlaps the owner's switch-off waits for it and never switches the model on against it", async () => {
    const S = await seedOn("sw-race");
    let reg: Promise<unknown> | null = null;
    await adminTx(async (q) => {
      // the owner's command in miniature: lock the default row, then the model row, then (while a registration is racing for them) record the choice
      await q(`select 1 from public.studio_machine_default where studio_id=$1 for update`, [S.studioId]);
      await q(`select 1 from public.studio_machine_models where studio_id=$1 and model_id=$2 for update`, [S.studioId, SEN]);
      reg = adminQuery(`insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name) values ($1,$2,3,$3)`, [S.studioId, SEN, `Race ${randomUUID().slice(0, 8)}`]);
      await new Promise((r) => setTimeout(r, 600));
      await q(`insert into public.studio_machine_setting_events (studio_id, kind, model_id, value, actor_user_id) values ($1,'model_set',$2,'{"enabled": false}'::jsonb,$3)`, [S.studioId, SEN, S.userId]);
    });
    await reg;
    expect((await models(S.studioId))[SEN], "the registration saw the owner's committed choice").toBe(false);
    expect(await eventCount(S.studioId, "model_set")).toBe(1);
  });

  it("a studio whose ONLY Senior unit was retired before the migration seeded that model OFF with no decision on record: a replacement unit turns it on; an owner's recorded choice is still never overridden", async () => {
    const S = await seedOn("sw-retired-only");
    // The pre-migration shape: a retired Senior unit, the model seeded off, no event. The trigger is disabled only to build that state.
    await adminQuery(`alter table public.studio_machines disable trigger studio_machines_enable_model`);
    try {
      const old = await unitOf(S.studioId, SEN, 3, false);
      await adminQuery(`update public.studio_machines set retired_at = now() where id = $1`, [old]);
    } finally {
      await adminQuery(`alter table public.studio_machines enable trigger studio_machines_enable_model`);
    }
    expect((await models(S.studioId))[SEN]).toBe(false);
    expect(await eventCount(S.studioId, "model_set")).toBe(0);
    await unitOf(S.studioId, SEN, 3, false);
    expect((await models(S.studioId))[SEN], "the replacement unit turns the model on").toBe(true);
    expect(await eventCount(S.studioId, "model_set")).toBe(1);
    expect(await setModel(S.userId, S.studioId, SEN, false)).toBe("changed");
    await unitOf(S.studioId, SEN, 3, false);
    expect((await models(S.studioId))[SEN]).toBe(false);
    expect(await eventCount(S.studioId, "model_set")).toBe(2);
  });
});

describe("owner commands", () => {
  it("only an active owner of THAT studio may write; another studio's id and a nonexistent id give the SAME refusal (no existence oracle)", async () => {
    const other = await failure(setModel(B.userId, A.studioId, SEN, true));
    const nowhere = await failure(setModel(B.userId, randomUUID(), SEN, true));
    const member = await failure(setModel(memA.userId, A.studioId, SEN, true));
    const rec = await failure(setModel(recept, A.studioId, SEN, true));
    for (const e of [other, nowhere, member, rec]) expect(e?.message).toBe("Not available.");
    expect(other?.code).toBe(nowhere?.code);
    const d1 = await failure(setDefault(B.userId, A.studioId, PUR));
    const d2 = await failure(setDefault(B.userId, randomUUID(), PUR));
    const d3 = await failure(setDefault(memA.userId, A.studioId, PUR));
    expect(d1?.message).toBe("Not available.");
    expect(d2?.message).toBe(d1?.message);
    expect(d3?.message).toBe(d1?.message);
    expect((await models(A.studioId))[SEN]).toBe(false);
  });

  it("anon and a bare authenticated role without the command's owner check cannot reach the tables directly", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      for (const t of ["studio_machine_models", "studio_machine_default", "studio_machine_setting_events"]) {
        const e = await failure(asRole(role, (q) => q(`select * from public.${t} limit 1`)));
        expect(e?.message, `${role} ${t}`).toMatch(/permission denied/);
      }
    }
    const e = await failure(asRole("anon", (q) => q(`select public.set_studio_machine_model($1,$2,true)`, [A.studioId, PUR])));
    expect(e?.message).toMatch(/permission denied/);
  });

  it("THE DEFAULT RULE IS REFUSE: switching off the default is refused and writes nothing; the owner moves the default first; nothing re-picks a default; at least one model is always on", async () => {
    const S = await seedOn("sw-refuse");
    expect(await setModel(S.userId, S.studioId, PUR, false)).toBe("is_default");
    expect((await models(S.studioId))[PUR]).toBe(true);
    expect(await dflt(S.studioId)).toBe(PUR);
    expect(await eventCount(S.studioId)).toBe(0);
    expect(await setModel(S.userId, S.studioId, SEN, true)).toBe("changed");
    expect(await dflt(S.studioId), "switching another model on never moves the default").toBe(PUR);
    expect(await setDefault(S.userId, S.studioId, SEN)).toBe("changed");
    expect(await setModel(S.userId, S.studioId, PUR, false)).toBe("changed");
    expect(await dflt(S.studioId), "switching a non-default model off never moves the default").toBe(SEN);
    expect(await setModel(S.userId, S.studioId, SEN, false)).toBe("is_default");
    const on = Object.entries(await models(S.studioId)).filter(([, v]) => v).map(([k]) => k);
    expect(on, "the last model on is the default, and the default cannot be switched off").toEqual([SEN]);
    const ev = (await adminQuery(`select kind, model_id, actor_user_id, value from public.studio_machine_setting_events where studio_id=$1 order by id`, [S.studioId])).rows as { kind: string; model_id: string; actor_user_id: string; value: unknown }[];
    expect(ev.map((e) => `${e.kind} ${e.model_id}`)).toEqual([`model_set ${SEN}`, `unit_created ${SEN}`, `default_set ${SEN}`, `model_set ${PUR}`]);
    for (const e of ev) expect(e.actor_user_id).toBe(S.userId);
    expect(JSON.stringify(ev)).not.toMatch(/@/);
  });

  it("THE DATABASE refuses a dangling default on every path: switching the default's row off directly, pointing the default at an off model, a null default, or a false flag", async () => {
    const S = await seedOn("sw-fk");
    expect((await failure(adminQuery(`update public.studio_machine_models set enabled = false where studio_id=$1 and model_id=$2`, [S.studioId, PUR])))?.code).toBe("23503");
    expect((await failure(adminQuery(`update public.studio_machine_default set model_id = $2 where studio_id=$1`, [S.studioId, JUN])))?.code).toBe("23503");
    expect((await failure(adminQuery(`update public.studio_machine_default set model_id = null where studio_id=$1`, [S.studioId])))?.code).toBe("23502");
    expect((await failure(adminQuery(`update public.studio_machine_default set model_enabled = false where studio_id=$1`, [S.studioId])))?.code).toBe("23514");
    expect(await dflt(S.studioId)).toBe(PUR);
    expect((await models(S.studioId))[PUR]).toBe(true);
  });

  it("the default must be a switched-on model; a null or unknown model is refused; nothing is written", async () => {
    const S = await seedOn("sw-default");
    expect(await setDefault(S.userId, S.studioId, SEN)).toBe("not_enabled");
    expect(await setDefault(S.userId, S.studioId, PRO)).toBe("not_enabled");
    expect(await setDefault(S.userId, S.studioId, PUR)).toBe("unchanged");
    expect((await failure(setDefault(S.userId, S.studioId, null)))?.message).toBe("Not available.");
    expect((await failure(setDefault(S.userId, S.studioId, "dectro-apilus:bogus")))?.message).toBe("Not available.");
    expect((await failure(setModel(S.userId, S.studioId, "dectro-apilus:bogus", true)))?.message).toBe("Not available.");
    expect(await eventCount(S.studioId)).toBe(0);
    expect(await dflt(S.studioId)).toBe(PUR);
  });

  it("switching Senior on gives the studio ONE live unit from the newest published contract, reused after; switching it off retires nothing", async () => {
    const S = await seedOn("sw-senior-on");
    expect(await setModel(S.userId, S.studioId, SEN, true)).toBe("changed");
    const units = await liveUnits(S.studioId, SEN);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ display_name: "Apilus Senior 3G", machine_profile_version: 3 });
    expect(await eventCount(S.studioId, "unit_created")).toBe(1);
    expect(await setModel(S.userId, S.studioId, SEN, false)).toBe("changed");
    expect(await liveUnits(S.studioId, SEN), "switching off retires nothing").toHaveLength(1);
    expect(await setModel(S.userId, S.studioId, SEN, true)).toBe("changed");
    expect((await liveUnits(S.studioId, SEN)).map((u) => u.id)).toEqual([units[0]!.id]);
    expect(await eventCount(S.studioId, "unit_created")).toBe(1);
  });

  it("a Senior unit the owner already registered is reused, and a name already used in the studio (a retired unit keeps its name) is never taken twice", async () => {
    const S = await seedOn("sw-name");
    const mine = await unitOf(S.studioId, SEN, 3);
    expect(await setModel(S.userId, S.studioId, SEN, false)).toBe("changed");
    expect(await setModel(S.userId, S.studioId, SEN, true)).toBe("changed");
    expect((await liveUnits(S.studioId, SEN)).map((u) => u.id)).toEqual([mine]);
    await adminQuery(`update public.studio_machines set display_name = 'Apilus Senior 3G', retired_at = now() where id = $1`, [mine]);
    expect(await setModel(S.userId, S.studioId, SEN, false)).toBe("changed");
    expect(await setModel(S.userId, S.studioId, SEN, true)).toBe("changed");
    const live = await liveUnits(S.studioId, SEN);
    expect(live.map((u) => u.display_name)).toEqual(["Apilus Senior 3G (2)"]);
    expect(live[0]!.id).not.toBe(mine);
  });

  it("a model with NO published contract cannot be switched on and nothing is written (its contract rows are hidden inside one rolled-back transaction)", async () => {
    const S = await seedOn("sw-unpublished");
    const seen: { answer?: string; on?: boolean; units?: number; events?: number } = {};
    const ROLLBACK = new Error("rollback on purpose");
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(`delete from public.machine_profile_mode_contract where machine_profile_id = $1`, [JUN]);
      await q(`set local role authenticated`);
      await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: S.userId, role: "authenticated" })]);
      seen.answer = (await q(`select public.set_studio_machine_model($1,$2,true) as r`, [S.studioId, JUN])).rows[0].r as string;
      await q(`reset role`);
      seen.on = (await q(`select enabled from public.studio_machine_models where studio_id=$1 and model_id=$2`, [S.studioId, JUN])).rows[0].enabled as boolean;
      seen.units = Number((await q(`select count(*)::int n from public.studio_machines where studio_id=$1`, [S.studioId])).rows[0].n);
      seen.events = Number((await q(`select count(*)::int n from public.studio_machine_setting_events where studio_id=$1`, [S.studioId])).rows[0].n);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
    expect(seen).toEqual({ answer: "unpublished", on: false, units: 0, events: 0 });
  });

  it("XCell Pro cannot be switched on while it has no published contract (nothing could chart it); switching it off, or xCell Pur on, creates no unit", async () => {
    const S = await seedOn("sw-pro");
    expect(await setModel(S.userId, S.studioId, PRO, true)).toBe("unpublished");
    expect((await models(S.studioId))[PRO]).toBe(false);
    expect(await setDefault(S.userId, S.studioId, PRO)).toBe("not_enabled");
    expect(await eventCount(S.studioId)).toBe(0);
    expect(await setModel(S.userId, S.studioId, PRO, false)).toBe("unchanged");
    expect(await setModel(S.userId, S.studioId, PUR, true)).toBe("unchanged");
    expect(Number((await adminQuery(`select count(*)::int n from public.studio_machines where studio_id=$1`, [S.studioId])).rows[0].n)).toBe(0);
  });

  it("with the rollout OFF the commands refuse and the choices read returns nothing", async () => {
    await setRollout("off");
    try {
      expect((await failure(setModel(A.userId, A.studioId, SEN, true)))?.message).toMatch(/not available yet/);
      expect((await failure(setDefault(A.userId, A.studioId, PUR)))?.message).toMatch(/not available yet/);
      expect(await choices(A.userId)).toEqual([]);
    } finally { await setRollout("all"); }
  });

  it("a studio NOT on the machine_switches pilot list is refused and reads nothing, while a listed studio works", async () => {
    const S = await seedStudio("sw-unlisted");
    expect((await failure(setModel(S.userId, S.studioId, SEN, true)))?.message).toMatch(/not available yet/);
    expect((await choices(S.userId)).filter((r) => r.studio_id === S.studioId)).toEqual([]);
    await onPilot(S);
    expect((await choices(S.userId)).filter((r) => r.studio_id === S.studioId)).toHaveLength(4);
  });
});

describe("get_studio_machine_choices: no argument, the caller's own studios, the minimum", () => {
  it("an owner and a practitioner member see their own studio's switches and its one default; a receptionist and another studio see none of it", async () => {
    const own = await choices(memA.userId);
    expect(own.every((r) => r.studio_id === A.studioId)).toBe(true);
    // EVERY model is returned with its switch, so an off model is a row that says off (never a missing row)
    expect(own.map((r) => r.model_id).sort()).toEqual([PUR, PRO, SEN, JUN].sort());
    expect(own.find((r) => r.model_id === PUR)).toMatchObject({ is_default: true, enabled: true });
    expect(own.find((r) => r.model_id === JUN)).toMatchObject({ enabled: false, is_default: false });
    expect(own.filter((r) => r.is_default)).toHaveLength(1);
    expect(await choices(recept)).toEqual([]);
    expect((await choices(B.userId)).every((r) => r.studio_id === B.studioId)).toBe(true);
    expect(Object.keys(own[0]!).sort()).toEqual(["enabled", "is_default", "model_id", "studio_id"]);
    const fnArgs = (await adminQuery(`select pronargs from pg_proc where proname='get_studio_machine_choices'`)).rows[0].pronargs;
    expect(Number(fnArgs)).toBe(0);
  });
});

describe("events: closed shapes, append-only, by user id", () => {
  it("a free-text or extra-key value is refused for every kind", async () => {
    const S = await seedOn("sw-shape");
    const ins = (kind: string, value: unknown, model: string | null = PUR) =>
      failure(adminQuery(`insert into public.studio_machine_setting_events (studio_id, kind, model_id, value) values ($1,$2,$3,$4::jsonb)`, [S.studioId, kind, model, JSON.stringify(value)]));
    expect(await ins("model_set", { enabled: true })).toBeNull();
    expect(await ins("model_set", { enabled: "yes" })).not.toBeNull();
    expect(await ins("model_set", { enabled: true, note: "free text" })).not.toBeNull();
    expect(await ins("model_set", {})).not.toBeNull();
    expect(await ins("default_set", { default: true })).toBeNull();
    expect(await ins("default_set", { default: "ask" }), "there is no Ask state").not.toBeNull();
    expect(await ins("default_set", { default: "someone@example.com" })).not.toBeNull();
    expect(await ins("default_set", { default: true, extra: 1 })).not.toBeNull();
    expect(await ins("unit_created", { created: true })).toBeNull();
    expect(await ins("unit_created", { created: false })).not.toBeNull();
    expect(await ins("unit_created", { created: true, who: "x" })).not.toBeNull();
    expect(await ins("other_kind", { enabled: true })).not.toBeNull();
    expect(await ins("model_set", { enabled: true }, "dectro-apilus:bogus")).not.toBeNull();
    expect(await ins("model_set", { enabled: true }, null), "every event names its model").not.toBeNull();
  });

  it("update, delete and truncate are refused", async () => {
    const S = await seedOn("sw-append");
    expect(await setModel(S.userId, S.studioId, JUN, false)).toBe("unchanged"); // a first explicit choice leaves one event
    expect(await eventCount(S.studioId)).toBe(1);
    expect((await failure(adminQuery(`update public.studio_machine_setting_events set kind = kind where studio_id = $1`, [S.studioId])))?.message).toMatch(/append-only/);
    expect((await failure(adminQuery(`delete from public.studio_machine_setting_events where studio_id = $1`, [S.studioId])))?.message).toMatch(/append-only/);
    expect((await failure(adminQuery(`truncate public.studio_machine_setting_events`)))?.message).toMatch(/append-only/);
  });

  it("removing a studio removes its settings and events (CASCADE) and is never blocked by them", async () => {
    const S = await seedOn("sw-cascade");
    await setModel(S.userId, S.studioId, SEN, true);
    await setDefault(S.userId, S.studioId, SEN);
    expect(await eventCount(S.studioId), "model_set, unit_created, default_set").toBe(3);
    const gone = await failure(adminQuery(`delete from public.studios where id = $1`, [S.studioId]));
    expect(gone).toBeNull();
    for (const t of ["studio_machine_models", "studio_machine_default", "studio_machine_setting_events"]) {
      expect(Number((await adminQuery(`select count(*)::int n from public.${t} where studio_id=$1`, [S.studioId])).rows[0].n), t).toBe(0);
    }
  });
});

describe("the unspecified-machine placeholder is NOT a registered unit (0385 rebase items, each excluded by name)", () => {
  const placeholderOf = (user: string, studio: string) =>
    asUser(user, async (q) => (await q(`select public.ensure_unspecified_machine($1) as id`, [studio])).rows[0].id as string);

  it("the seed: a studio holding ONLY the placeholder seeds xCell Pur ON and the default, and every other model OFF", async () => {
    const S = await seedOn("sw-ph-seed");
    await placeholderOf(S.userId, S.studioId);
    await adminQuery(`delete from public.studio_machine_models where studio_id=$1`, [S.studioId]);
    await adminQuery(`select public.seed_studio_machine_settings($1)`, [S.studioId]);
    expect(await models(S.studioId)).toEqual({ [PUR]: true, [PRO]: false, [SEN]: false, [JUN]: false });
    expect(await dflt(S.studioId)).toBe(PUR);
  });

  it("the seed with a placeholder AND a Senior unit: Senior is on because of the REAL unit, and the default stays xCell Pur", async () => {
    const S = await seedOn("sw-ph-seed2");
    await placeholderOf(S.userId, S.studioId);
    await unitOf(S.studioId, SEN, 3);
    await adminQuery(`delete from public.studio_machine_models where studio_id=$1`, [S.studioId]);
    await adminQuery(`select public.seed_studio_machine_settings($1)`, [S.studioId]);
    expect(await models(S.studioId)).toEqual({ [PUR]: true, [PRO]: false, [SEN]: true, [JUN]: false });
    expect(await dflt(S.studioId)).toBe(PUR);
  });

  it("the enable trigger: creating the placeholder switches no model on and writes no event", async () => {
    const S = await seedStudio("sw-ph-trg");
    const before = await models(S.studioId);
    await placeholderOf(S.userId, S.studioId);
    expect(await models(S.studioId)).toEqual(before);
    expect(await eventCount(S.studioId)).toBe(0);
  });

  it("the commands: a model is never a unit id, so the placeholder cannot be named as a model or a default", async () => {
    const S = await seedOn("sw-ph-cmds");
    await placeholderOf(S.userId, S.studioId);
    expect(await setModel(S.userId, S.studioId, SEN, true)).toBe("changed");
    expect(await setDefault(S.userId, S.studioId, SEN)).toBe("changed");
    const err = await failure(setDefault(S.userId, S.studioId, "unspecified:xcell-pur"));
    expect(err, "a placeholder id is not a model").not.toBeNull();
  });

  it("COMMAND CENSUS: every 0419 function that reads studio_machines excludes the placeholder by name; the default command and the read touch no unit at all", async () => {
    const def = async (name: string) =>
      (await adminQuery(`select pg_get_functiondef(p.oid) as d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [name])).rows.map((r) => r.d as string).join("\n");
    for (const name of ["seed_studio_machine_settings", "studio_machines_enable_model_trigger", "set_studio_machine_model", "apply_block_machine_identity"]) {
      const d = await def(name);
      expect(d, `${name} must read studio_machines`).toContain("studio_machines");
      expect(d, `${name} must exclude the placeholder`).toContain("is_unspecified");
    }
    for (const name of ["set_studio_machine_default", "get_studio_machine_choices"]) {
      expect(await def(name), `${name} reads no unit`).not.toMatch(/studio_machines\b/);
    }
  });
});

describe("grants and RLS, by name", () => {
  it("RLS is on with NO policy, and no role has any table privilege on the three tables", async () => {
    for (const t of ["studio_machine_models", "studio_machine_default", "studio_machine_setting_events"]) {
      const c = (await adminQuery(`select relrowsecurity from pg_class where oid = $1::regclass`, [`public.${t}`])).rows[0];
      expect(c.relrowsecurity, t).toBe(true);
      expect(Number((await adminQuery(`select count(*)::int n from pg_policies where schemaname='public' and tablename=$1`, [t])).rows[0].n), t).toBe(0);
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        const r = await adminQuery(`select has_table_privilege($1, $2::regclass, 'select,insert,update,delete,truncate') p`, [role === "public" ? "public" : role, `public.${t}`]).catch(() => null);
        if (r) expect(r.rows[0].p, `${role} ${t}`).toBe(false);
      }
    }
  });

  it("the three commands execute for authenticated only; every internal function for nobody; anon, public and service_role are revoked by name", async () => {
    const callable = ["set_studio_machine_model(uuid,text,boolean)", "set_studio_machine_default(uuid,text)", "get_studio_machine_choices()"];
    const internal = ["seed_studio_machine_settings(uuid)", "studios_seed_machine_settings_trigger()", "studio_machine_setting_events_guard()", "studio_machine_setting_events_truncate_guard()",
      "apply_block_machine_identity(uuid,uuid,text,uuid,text,timestamptz,text,text)"];
    const priv = async (role: string, sig: string) => (await adminQuery(`select has_function_privilege($1, $2::regprocedure, 'execute') p`, [role, `public.${sig}`])).rows[0].p as boolean;
    for (const f of callable) {
      expect(await priv("authenticated", f), f).toBe(true);
      for (const r of ["anon", "service_role"]) expect(await priv(r, f), `${r} ${f}`).toBe(false);
    }
    for (const f of internal) for (const r of ["anon", "authenticated", "service_role"]) expect(await priv(r, f), `${r} ${f}`).toBe(false);
  });
});

describe("apply_block_machine_identity: the xCell Pur model with a legacy-column mode", () => {
  const LEG_MODES = ["thermolysis", "blend", "galvanic"];

  it("records Pur + each legacy mode (no unit) and with the studio's own Pur unit, as the legacy modes, without a contract row", async () => {
    const S = await seedOn("sw-id-ok");
    for (const mode of LEG_MODES) {
      const s = await seedSession(S);
      await identity(s.blockId, S.studioId, PUR, null, mode);
      expect(await blockIdentity(s.blockId)).toEqual({ machine_profile_id: PUR, studio_machine_id: null, machine_mode_key: mode });
    }
    const unit = await unitOf(S.studioId, PUR, 1);
    const s2 = await seedSession(S);
    await identity(s2.blockId, S.studioId, PUR, unit, "blend");
    expect(await blockIdentity(s2.blockId)).toEqual({ machine_profile_id: PUR, studio_machine_id: unit, machine_mode_key: "blend" });
  });

  it("is refused for an unknown mode, no mode, a different model, another studio's unit, and a unit of another profile", async () => {
    const S = await seedOn("sw-id-no");
    const T = await seedOn("sw-id-other");
    const s = await seedSession(S);
    expect((await failure(identity(s.blockId, S.studioId, PUR, null, "bogus")))?.message).toMatch(/mode needs a registered machine/);
    expect((await failure(identity(s.blockId, S.studioId, PUR, null, null)))?.message).toMatch(/must be the xCell Pur machine/);
    expect((await failure(identity(s.blockId, S.studioId, SEN, null, "thermolysis")))?.message).toMatch(/mode needs a registered machine/);
    const theirs = await unitOf(T.studioId, PUR, 1);
    expect((await failure(identity(s.blockId, S.studioId, PUR, theirs, "thermolysis")))?.message).toMatch(/not available in this studio/);
    const senior = await unitOf(S.studioId, SEN, 3);
    expect((await failure(identity(s.blockId, S.studioId, PUR, senior, "thermolysis")))?.message).toMatch(/does not match the selected model/);
    expect(await blockIdentity(s.blockId)).toEqual({ machine_profile_id: null, studio_machine_id: null, machine_mode_key: null });
  });

  it("a NEW assignment is refused when the model is switched off or the rollout is off; the refusal writes nothing", async () => {
    const S = await seedOn("sw-id-off");
    const s = await seedSession(S);
    await xcellOff(S);
    expect((await failure(identity(s.blockId, S.studioId, PUR, null, "thermolysis")))?.message).toMatch(/not available for new settings/);
    await setModel(S.userId, S.studioId, PUR, true);
    await setRollout("off");
    try { expect((await failure(identity(s.blockId, S.studioId, PUR, null, "thermolysis")))?.message).toMatch(/not available for new settings/); } finally { await setRollout("all"); }
    expect(await blockIdentity(s.blockId)).toEqual({ machine_profile_id: null, studio_machine_id: null, machine_mode_key: null });
  });

  it("a NEW binding to a model that is switched off is refused, native or the legacy xCell choice, whatever unit is named; an unchanged existing identity still saves; the rollout off makes the switch dormant", async () => {
    const S = await seedOn("sw-id-native-off");
    const senior = await unitOf(S.studioId, SEN, 3);
    const kept = await seedSession(S);
    await identity(kept.blockId, S.studioId, SEN, senior, "flash");
    await setModel(S.userId, S.studioId, SEN, false);
    const fresh = await seedSession(S);
    expect((await failure(identity(fresh.blockId, S.studioId, SEN, senior, "flash")))?.message).toMatch(/switched off for this studio/);
    expect(await blockIdentity(fresh.blockId)).toEqual({ machine_profile_id: null, studio_machine_id: null, machine_mode_key: null });
    await identity(kept.blockId, S.studioId, SEN, senior, "flash"); // unchanged: not a new binding
    await setRollout("off");
    try { await identity(fresh.blockId, S.studioId, SEN, senior, "flash"); } finally { await setRollout("all"); }
    expect((await blockIdentity(fresh.blockId)).machine_profile_id).toBe(SEN);
    // the legacy xCell choice is the xCell model: off refuses a new area on it too
    const legacy = await seedSession(S);
    await xcellOff(S);
    expect((await failure(identity(legacy.blockId, S.studioId, "dectro-apilus:xcell", null, null)))?.message).toMatch(/switched off for this studio/);
    await setModel(S.userId, S.studioId, PUR, true);
    await identity(legacy.blockId, S.studioId, "dectro-apilus:xcell", null, null);
  });

  it("an OLD block (created before the xCell was switched off) holding legacy READINGS is re-saved as the legacy xCell while xCell is OFF, for each reading column, including the older intensity and duration columns", async () => {
    const S = await seedOn("sw-id-oldlegacy");
    const cols = ["thermolysis_intensity_percent", "intensity", "duration_seconds", "galvanic_intensity_percent"];
    const blocks: string[] = [];
    for (const c of cols) {
      const s = await seedSession(S);
      await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, ${c}) values ($1,$2,'Upper lip','thermo',10)`, [s.sessionId, s.blockId]);
      blocks.push(s.blockId);
    }
    await xcellOff(S);
    for (const b of blocks) {
      await identity(b, S.studioId, "dectro-apilus:xcell", null, null);
      expect((await blockIdentity(b)).machine_profile_id).toBe("dectro-apilus:xcell");
    }
  });

  it("THE ABUSE PATHS are refused with xCell off: a block holding only the sticky frequency, only a mode selection, both, or nothing; and a block created AFTER the switch-off even with a reading; the refusal writes nothing", async () => {
    const S = await seedOn("sw-id-abuse");
    const freq = await seedSession(S);
    const mode = await seedSession(S);
    const both = await seedSession(S);
    const empty = await seedSession(S);
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(`update public.session_blocks set machine_frequency = '13.56 MHz' where id = $1`, [freq.blockId]);
      await q(`update public.session_blocks set mode = 'thermolysis' where id = $1`, [mode.blockId]);
      await q(`update public.session_blocks set mode = 'thermolysis', machine_frequency = '13.56 MHz' where id = $1`, [both.blockId]);
    });
    await xcellOff(S);
    const late = await seedSession(S); // created after the switch-off
    await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, thermolysis_intensity_percent) values ($1,$2,'Upper lip','thermo',10)`, [late.sessionId, late.blockId]);
    for (const b of [freq, mode, both, empty, late]) {
      expect((await failure(identity(b.blockId, S.studioId, "dectro-apilus:xcell", null, null)))?.message).toMatch(/switched off for this studio/);
      expect(await blockIdentity(b.blockId)).toEqual({ machine_profile_id: null, studio_machine_id: null, machine_mode_key: null });
    }
    // the exemption is the legacy xCell identity only: an old block with readings cannot move to xCell Pur + a legacy mode
    const old = await seedSession(S);
    expect((await failure(identity(old.blockId, S.studioId, PUR, null, "blend")))?.message).toMatch(/not available for new settings/);
  });

  it("the freeze and the readings guard SEE the older columns: a block whose only reading is intensity, duration or galvanic intensity cannot change identity or take a native one", async () => {
    const S = await seedOn("sw-id-oldcols");
    for (const c of ["intensity", "duration_seconds", "galvanic_intensity_percent"]) {
      const guard = await seedSession(S);
      await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, ${c}) values ($1,$2,'Upper lip','thermo',10)`, [guard.sessionId, guard.blockId]);
      const senior = await unitOf(S.studioId, SEN, 3);
      expect((await failure(identity(guard.blockId, S.studioId, SEN, senior, "flash")))?.message, `${c}: readings guard`).toMatch(/already holds xCell Pur readings/);
      const frozen = await seedSession(S);
      await identity(frozen.blockId, S.studioId, PUR, null, "thermolysis");
      await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, ${c}) values ($1,$2,'Upper lip','thermo',10)`, [frozen.sessionId, frozen.blockId]);
      expect((await failure(adminQuery(`update public.session_blocks set machine_mode_key='blend' where id=$1`, [frozen.blockId])))?.message, `${c}: identity freeze`).toMatch(/already holds readings/);
    }
  });

  const CREATE_LEGACY_SQL = `select public.create_block_with_initial_setup_and_identity(
    $1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8::text[],$9,$10,$11,$12,$13,$14,
    $15::jsonb,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,
    $27,$28,$29,$30::jsonb,$31) as r`;
  const createLegacyXcell = (S: SeededStudio, sessionId: string) => asUser(S.userId, async (q) => {
    const args: unknown[] = new Array(31).fill(null);
    args[0] = sessionId; args[1] = S.clientId;
    args[2] = JSON.stringify({ block_name: "Mode", primary_area: "Upper lip" }); args[3] = JSON.stringify({}); args[4] = JSON.stringify([]);
    args[5] = true; args[6] = "Upper lip"; args[7] = ["Upper lip"]; args[10] = "thermo"; args[23] = 30; // legacy content, written BEFORE the identity call
    args[30] = "dectro-apilus:xcell";
    return (await q(CREATE_LEGACY_SQL, args)).rows[0].r as { block_id: string };
  });

  it("a form opened BEFORE the switch-off and saved AFTER it is refused through the create wrapper, even when the off row's time is pushed past the block's (the block is new in this transaction, so never 'old'); nothing is left behind", async () => {
    const S = await seedOn("sw-create-after-off");
    const a = await seedSession(S);
    const before = Number((await adminQuery(`select count(*)::int n from public.session_blocks where session_id=$1`, [a.sessionId])).rows[0].n);
    await xcellOff(S);
    expect((await failure(createLegacyXcell(S, a.sessionId)))?.message).toMatch(/switched off for this studio/);
    // the abuse the created_at comparison alone would allow: an off row stamped LATER than the block the wrapper is about to create
    await adminQuery(`update public.studio_machine_models set updated_at = now() + interval '1 hour' where studio_id=$1 and model_id=$2`, [S.studioId, PUR]);
    expect((await failure(createLegacyXcell(S, a.sessionId)))?.message).toMatch(/switched off for this studio/);
    expect(Number((await adminQuery(`select count(*)::int n from public.session_blocks where session_id=$1`, [a.sessionId])).rows[0].n)).toBe(before);
    // control: with xCell on the same call succeeds, so the refusal above is the switch and not the arguments
    await adminQuery(`update public.studio_machine_models set enabled = true where studio_id=$1 and model_id=$2`, [S.studioId, PUR]);
    expect((await createLegacyXcell(S, a.sessionId)).block_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a caller with no studio, a practitioner of ANOTHER studio and a stranger get no choices rows, and every command refuses them with 42501", async () => {
    const S = await seedOn("sw-nostudio-a");
    const T = await seedOn("sw-nostudio-b");
    const nobody = randomUUID();
    expect(await choices(nobody)).toEqual([]);
    expect((await choices(T.userId)).filter((r) => r.studio_id === S.studioId)).toEqual([]);
    for (const who of [nobody, T.userId]) {
      expect((await failure(setModel(who, S.studioId, PUR, false)))?.message).toMatch(/Not available/);
      expect((await failure(setDefault(who, S.studioId, PUR)))?.message).toMatch(/Not available/);
    }
    expect((await models(S.studioId))[PUR]).toBe(true);
  });

  it("an EXISTING block with an UNCHANGED identity still saves with the model off and the rollout Off; a CHANGED one does not", async () => {
    const S = await seedOn("sw-id-keep");
    const s = await seedSession(S);
    await identity(s.blockId, S.studioId, PUR, null, "thermolysis");
    await xcellOff(S);
    await setRollout("off");
    try {
      await identity(s.blockId, S.studioId, PUR, null, "thermolysis");
      expect(await blockIdentity(s.blockId)).toEqual({ machine_profile_id: PUR, studio_machine_id: null, machine_mode_key: "thermolysis" });
      expect((await failure(identity(s.blockId, S.studioId, PUR, null, "galvanic")))?.message).toMatch(/not available for new settings/);
    } finally { await setRollout("all"); }
  });

  it("a block holding legacy readings takes the Pur legacy identity, but another native identity is still refused (the existing identity rules stand)", async () => {
    const S = await seedOn("sw-id-readings");
    const s = await seedSession(S);
    await adminTx(async (q) => { await q(`set local session_replication_role = replica`); await q(`update public.session_blocks set energy_level = 3 where id = $1`, [s.blockId]); });
    await identity(s.blockId, S.studioId, PUR, null, "thermolysis");
    const senior = await unitOf(S.studioId, SEN, 3);
    expect((await failure(identity(s.blockId, S.studioId, SEN, senior, null)))?.message).toMatch(/already holds xCell Pur readings/);
  });

  it("a block with a stale legacy mode and frequency takes a native identity and keeps those columns untouched; an entry with a legacy reading still blocks the native identity", async () => {
    const S = await seedOn("sw-d34");
    const s = await seedSession(S);
    await adminTx(async (q) => { await q(`set local session_replication_role = replica`); await q(`update public.session_blocks set mode = 'galv', machine_frequency = '13.56 MHz' where id = $1`, [s.blockId]); });
    const senior = await unitOf(S.studioId, SEN, 3);
    await identity(s.blockId, S.studioId, SEN, senior, "flash");
    const row = (await adminQuery(`select mode, machine_frequency, machine_profile_id from public.session_blocks where id=$1`, [s.blockId])).rows[0];
    expect(row.mode).toBe("galv");
    expect(row.machine_frequency).toBe("13.56 MHz");
    expect(row.machine_profile_id).toBe(SEN);
    expect((await adminQuery(`select public.block_holds_legacy_readings($1) h`, [s.blockId])).rows[0].h).toBe(false);
    const S2 = await seedOn("sw-d4");
    const s2 = await seedSession(S2);
    await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, galvanic_ma) values ($1,$2,'Upper lip','galv',2)`, [s2.sessionId, s2.blockId]);
    const senior2 = await unitOf(S2.studioId, SEN, 3);
    expect((await failure(identity(s2.blockId, S2.studioId, SEN, senior2, "flash")))?.message).toMatch(/already holds/);
  });

  it("an UNTOUCHED saved block is not frozen: a block saved with only an area, the sticky frequency and a mode selection can still change machine, and so can one whose only entry has no reading", async () => {
    const S = await seedOn("sw-untouched");
    const s = await seedSession(S);
    await adminTx(async (q) => { await q(`set local session_replication_role = replica`); await q(`update public.session_blocks set mode = 'thermo', machine_frequency = '27.12 MHz' where id = $1`, [s.blockId]); });
    await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode) values ($1,$2,'Upper lip','thermo')`, [s.sessionId, s.blockId]);
    expect((await adminQuery(`select public.block_holds_legacy_readings($1) h`, [s.blockId])).rows[0].h).toBe(false);
    const senior = await unitOf(S.studioId, SEN, 3);
    await identity(s.blockId, S.studioId, SEN, senior, "flash");
    expect(await failure(adminQuery(`update public.session_blocks set machine_profile_id=$2, studio_machine_id=null, machine_mode_key='thermolysis' where id=$1`, [s.blockId, PUR]))).toBeNull();
    expect(await failure(adminQuery(`update public.session_blocks set machine_mode_key='blend' where id=$1`, [s.blockId]))).toBeNull();
    // the moment a reading is recorded the identity freezes
    await adminTx(async (q) => { await q(`set local session_replication_role = replica`); await q(`update public.electrolysis_entries set thermolysis_intensity_percent = 30 where block_id = $1`, [s.blockId]); });
    expect((await failure(adminQuery(`update public.session_blocks set machine_mode_key='galvanic' where id=$1`, [s.blockId])))?.message).toMatch(/already holds readings/);
  });

  it("the legacy xCell identity (no unit, no mode) is untouched, and a historical legacy-xCell block reopens unchanged", async () => {
    const S = await seedOn("sw-id-legacy");
    const s = await seedSession(S);
    await setLegacyMode(s.blockId);
    await identity(s.blockId, S.studioId, LEGACY, null, null);
    const before = await blockIdentity(s.blockId);
    expect(before).toEqual({ machine_profile_id: LEGACY, studio_machine_id: null, machine_mode_key: null });
    await xcellOff(S);
    await setRollout("off");
    try {
      await identity(s.blockId, S.studioId, LEGACY, null, null);
      expect(await blockIdentity(s.blockId)).toEqual(before);
      expect((await failure(identity(s.blockId, S.studioId, LEGACY, null, "thermolysis")))?.message).toMatch(/mode needs a registered machine/);
    } finally { await setRollout("all"); }
  });

  it("the existing contract rules still hold for a native unit (a mode outside the contract is refused)", async () => {
    const S = await seedOn("sw-id-contract");
    const s = await seedSession(S);
    const senior = await unitOf(S.studioId, SEN, 3);
    expect((await failure(identity(s.blockId, S.studioId, SEN, senior, "not-a-mode")))?.message).toMatch(/does not offer that mode/);
    await identity(s.blockId, S.studioId, SEN, senior, "flash");
    expect((await blockIdentity(s.blockId)).machine_mode_key).toBe("flash");
  });
});

describe("DB-level freeze: a block holding readings cannot change its machine identity", () => {
  const ENTRY = (block: string, _studio: string) =>
    [`insert into public.electrolysis_entries (session_id, block_id, area, mode, thermolysis_intensity_percent) values ((select session_id from public.session_blocks where id=$1),$1,'Upper lip','thermo',40)`, [block]] as const;
  const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("refuses a change of model, unit or mode once an entry holds a reading; first assignment and an unchanged identity stay allowed; a soft-deleted entry is not a reading", async () => {
    const S = await seedOn("sw-frz");
    const s = await seedSession(S);
    await adminQuery(`update public.session_blocks set machine_profile_id=$2, machine_mode_key='thermolysis' where id=$1`, [s.blockId, PUR]); // first assignment
    const [q, p] = ENTRY(s.blockId, S.studioId);
    const ins = await adminQuery(q + " returning id", [...p]);
    for (const set of [`machine_mode_key='galvanic'`, `machine_profile_id='${LEGACY}'`, `machine_mode_key=null`]) {
      expect((await failure(adminQuery(`update public.session_blocks set ${set} where id=$1`, [s.blockId])))?.message, set).toMatch(/already holds readings/);
    }
    await adminQuery(`update public.session_blocks set machine_mode_key='thermolysis' where id=$1`, [s.blockId]); // unchanged: allowed
    await adminQuery(`update public.electrolysis_entries set deleted_at = now() where id=$1`, [ins.rows[0].id]);
    await adminQuery(`update public.session_blocks set machine_mode_key='galvanic' where id=$1`, [s.blockId]);
    expect((await blockIdentity(s.blockId)).machine_mode_key).toBe("galvanic");
  });

  it("COST of the block share lock: a burst of 200 reading writes timed with and without the trigger (measured, reported, loosely bounded)", async () => {
    const S = await seedOn("sw-cost");
    const s = await seedSession(S);
    const burst = async () => {
      const t0 = performance.now();
      for (let i = 0; i < 200; i++) await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, thermolysis_intensity_percent) values ($1,$2,'Upper lip','thermo',$3)`, [s.sessionId, s.blockId, (i % 90) + 1]);
      return performance.now() - t0;
    };
    await burst(); // warm-up
    const withLock = await burst();
    await adminQuery(`alter table public.electrolysis_entries disable trigger electrolysis_entries_share_lock_block`);
    let without: number;
    try { await burst(); without = await burst(); } finally { await adminQuery(`alter table public.electrolysis_entries enable trigger electrolysis_entries_share_lock_block`); }
    console.log(`share-lock cost: with=${withLock.toFixed(0)}ms without=${without.toFixed(0)}ms per-write delta=${((withLock - without) / 200).toFixed(2)}ms`);
    expect(withLock).toBeLessThan(without * 3 + 500);
  });

  it("RACE A: a reading write in flight holds the block; a concurrent identity change waits, then is refused", async () => {
    const S = await seedOn("sw-race-a");
    const s = await seedSession(S);
    await adminQuery(`update public.session_blocks set machine_profile_id=$2, machine_mode_key='thermolysis' where id=$1`, [s.blockId, PUR]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let wrote!: () => void;
    const wroteP = new Promise<void>((r) => (wrote = r));
    const writer = adminTx(async (q) => { const [t, p] = ENTRY(s.blockId, S.studioId); await q(t, [...p]); wrote(); await gate; });
    await wroteP;
    let settled = false;
    const changer = failure(adminQuery(`update public.session_blocks set machine_mode_key='galvanic' where id=$1`, [s.blockId])).then((e) => { settled = true; return e; });
    await later(400);
    expect(settled, "the identity change must be waiting on the in-flight reading write").toBe(false);
    release();
    await writer;
    expect((await changer)?.message).toMatch(/already holds readings/);
    expect((await blockIdentity(s.blockId)).machine_mode_key).toBe("thermolysis");
  });

  it("RACE B: an identity change in flight holds the block; a concurrent reading write waits and then lands under the NEW identity", async () => {
    const S = await seedOn("sw-race-b");
    const s = await seedSession(S);
    await adminQuery(`update public.session_blocks set machine_profile_id=$2, machine_mode_key='thermolysis' where id=$1`, [s.blockId, PUR]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let changed!: () => void;
    const changedP = new Promise<void>((r) => (changed = r));
    const changer = adminTx(async (q) => { await q(`update public.session_blocks set machine_mode_key='galvanic' where id=$1`, [s.blockId]); changed(); await gate; });
    await changedP;
    let settled = false;
    const [t, p] = ENTRY(s.blockId, S.studioId);
    const writer = adminQuery(t, [...p]).then(() => { settled = true; });
    await later(400);
    expect(settled, "the reading write must wait for the in-flight identity change").toBe(false);
    release();
    await changer;
    await writer;
    expect((await blockIdentity(s.blockId)).machine_mode_key).toBe("galvanic");
    // and now that readings exist the identity is frozen
    expect((await failure(adminQuery(`update public.session_blocks set machine_mode_key='blend' where id=$1`, [s.blockId])))?.message).toMatch(/already holds readings/);
  });
});

describe("role gate, invoker lock, freeze as the lowest writing role", () => {
  it("a practitioner-role member may read the choices but never write them; a user whose practitioners row has any other role is refused (receptionist, when the chain allows that role)", async () => {
    const S = await seedOn("sw-role");
    const mem = await seedMember(S, "sw-role-m");
    expect((await choices(mem.userId)).length).toBeGreaterThan(0);
    expect((await failure(setModel(mem.userId, S.studioId, SEN, true)))?.message).toBe("Not available.");
    expect((await failure(setDefault(mem.userId, S.studioId, PUR)))?.message).toBe("Not available.");
    const rec = await seedMember(S, "sw-role-r");
    const set = await failure(adminQuery(`update public.practitioners set role = 'receptionist' where id = $1`, [rec.practitionerId]));
    if (set) { console.log("receptionist role not allowed on practitioners in this chain; the stacked run (roles migrations) must exercise this case"); return; }
    expect(await choices(rec.userId)).toEqual([]);
    expect((await failure(setModel(rec.userId, S.studioId, SEN, true)))?.message).toBe("Not available.");
  });

  it("a receptionist: a user who is an active studio receptionist and has NO practitioners row is refused by the choices read and the commands; practitioners.role never holds 'receptionist' in any chain", async () => {
    const have = (await adminQuery(`select to_regclass('public.studio_receptionists') t`)).rows[0].t;
    if (!have) { console.log("studio_receptionists is not in this chain; the stacked run exercises this case"); return; }
    const S = await seedOn("sw-recep");
    const u = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1,$2)`, [u, `sw-recep-${u.slice(0, 8)}@harness.local`]);
    await adminQuery(`insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1,$2,'Front desk',true)`, [S.studioId, u]);
    expect(await choices(u)).toEqual([]);
    expect((await failure(setModel(u, S.studioId, SEN, true)))?.message).toBe("Not available.");
    const chk = (await adminQuery(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.practitioners'::regclass and conname='practitioners_role_check'`)).rows[0].d as string;
    expect(chk).not.toMatch(/receptionist/);
  });

  it("the share-lock trigger is SECURITY INVOKER, and another studio's caller cannot lock this studio's block (even through a failing insert held open)", async () => {
    expect((await adminQuery(`select prosecdef from pg_proc where proname='reading_write_share_lock_block'`)).rows[0].prosecdef).toBe(false);
    const S = await seedOn("sw-lock-a");
    const O = await seedOn("sw-lock-b");
    const s = await seedSession(S);
    let blockedByLock: unknown = "not run";
    await adminTx(async (q) => {
      await q(`set local role authenticated`);
      await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: O.userId, role: "authenticated" })]);
      await failure(q(`insert into public.electrolysis_entries (session_id, block_id, area, mode, thermolysis_intensity_percent) values ($1,$2,'Upper lip','thermo',40)`, [s.sessionId, s.blockId]) as Promise<unknown>);
      // this transaction is now open (aborted) and would still hold any row lock the trigger took
      blockedByLock = await failure(adminTx(async (q2) => {
        await q2(`set local lock_timeout = '1500ms'`);
        await q2(`update public.session_blocks set machine_mode_key = machine_mode_key where id = $1`, [s.blockId]);
      }));
    }).catch(() => undefined);
    expect(blockedByLock, "a foreign caller must not hold a lock on this studio's block").toBeNull();
  });

  it("the freeze sees every entry as the lowest writing role (a practitioner member): the member can read the block's entries, and a direct identity change is refused by the freeze or by privileges, never silently allowed", async () => {
    const S = await seedOn("sw-frz-role");
    const mem = await seedMember(S, "sw-frz-m");
    const s = await seedSession(S);
    await adminQuery(`update public.session_blocks set machine_profile_id=$2, machine_mode_key='thermolysis' where id=$1`, [s.blockId, PUR]);
    await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, thermolysis_intensity_percent) values ($1,$2,'Upper lip','thermo',40)`, [s.sessionId, s.blockId]);
    const seen = await asUser(mem.userId, async (q) => Number((await q(`select count(*)::int n from public.electrolysis_entries where block_id=$1`, [s.blockId])).rows[0].n));
    expect(seen, "the member must see the entry the freeze has to find").toBe(1);
    const e = await failure(asUser(mem.userId, async (q) => { await q(`update public.session_blocks set machine_mode_key='galvanic' where id=$1`, [s.blockId]); }));
    expect(e?.message ?? "no error").toMatch(/already holds readings|permission denied/);
    expect((await blockIdentity(s.blockId)).machine_mode_key).toBe("thermolysis");
  });

  it("down: carries a rollout-Off refusal (the behavioural run is the manual down rehearsal: data checks fire first, so a populated test database cannot reach it)", () => {
    const d = readFileSync("supabase/rollbacks/0419_machine_switches.down.sql", "utf8");
    expect(d).toMatch(/platform_rollouts r where r\.key = 'machine_switches' and r\.mode <> 'off'/);
    expect(d).toMatch(/platform_rollout_studios s where s\.rollout_key = 'machine_switches'/);
    expect(d).toMatch(/rollout is not Off/);
  });
});

describe("forced RLS, one readings definition, no deadlock", () => {
  it("row level security is FORCED on the three tables", async () => {
    for (const t of ["studio_machine_models", "studio_machine_default", "studio_machine_setting_events"]) {
      const c = (await adminQuery(`select relrowsecurity, relforcerowsecurity from pg_class where oid = $1::regclass`, [`public.${t}`])).rows[0];
      expect(c, t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });

  it("the freeze trigger is SECURITY DEFINER and not callable by any role", async () => {
    expect((await adminQuery(`select prosecdef from pg_proc where proname='session_blocks_machine_identity_freeze'`)).rows[0].prosecdef).toBe(true);
    for (const r of ["anon", "authenticated", "service_role"]) {
      expect((await adminQuery(`select has_function_privilege($1,'public.session_blocks_machine_identity_freeze()','execute') p`, [r])).rows[0].p, r).toBe(false);
    }
  });

  it("the database function and the application helper agree on what 'holds legacy readings' means, case by case", async () => {
    const S = await seedOn("sw-agree");
    type Case = { name: string; block?: Record<string, unknown>; entry?: Record<string, unknown>; deleted?: boolean; reading: boolean };
    const cases: Case[] = [
      { name: "empty", reading: false },
      { name: "block mode alone (a selection, not a reading)", block: { mode: "thermo" }, reading: false },
      { name: "block modality", block: { apilus_modality: "Synchro" }, reading: true },
      { name: "block energy level", block: { energy_level: 3 }, reading: true },
      { name: "block frequency alone (a sticky default, not a reading)", block: { machine_frequency: "27.12 MHz" }, reading: false },
      { name: "entry thermolysis intensity", entry: { thermolysis_intensity_percent: 30 }, reading: true },
      { name: "entry thermolysis duration", entry: { thermolysis_duration_seconds: 2 }, reading: true },
      { name: "entry older intensity", entry: { intensity: 12 }, reading: true },
      { name: "entry older duration", entry: { duration_seconds: 1.5 }, reading: true },
      { name: "entry older galvanic intensity", entry: { galvanic_intensity_percent: 20 }, reading: true },
      { name: "entry galvanic ma", entry: { galvanic_ma: 1.5 }, reading: true },
      { name: "entry galvanic duration", entry: { galvanic_duration_seconds: 5 }, reading: true },
      { name: "entry units of lye", entry: { units_of_lye: 2 }, reading: true },
      { name: "entry energy level", entry: { energy_level: 4 }, reading: true },
      { name: "entry modality", entry: { apilus_modality: "Synchro" }, reading: true },
      { name: "entry pulse count only (not a reading)", entry: { pulse_count: 3 }, reading: false },
      { name: "entry with nothing", entry: {}, reading: false },
      { name: "soft-deleted entry with a reading", entry: { thermolysis_intensity_percent: 30 }, deleted: true, reading: false },
    ];
    for (const c of cases) {
      const s = await seedSession(S);
      if (c.block) {
        const cols = Object.keys(c.block);
        await adminTx(async (q) => {
          await q(`set local session_replication_role = replica`);
          await q(`update public.session_blocks set ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [s.blockId, ...cols.map((k) => (c.block as Record<string, unknown>)[k])]);
        });
      }
      let entryRow: Record<string, unknown> | undefined;
      if (c.entry) {
        const cols = ["session_id", "block_id", "area", "mode", ...Object.keys(c.entry)];
        const vals = [s.sessionId, s.blockId, "Upper lip", "thermo", ...Object.values(c.entry)];
        await adminQuery(`insert into public.electrolysis_entries (${cols.join(",")}) values (${vals.map((_, i) => `$${i + 1}`).join(",")})`, vals);
        if (c.deleted) await adminQuery(`update public.electrolysis_entries set deleted_at = now() where block_id = $1`, [s.blockId]);
        entryRow = { ...c.entry, deleted_at: c.deleted ? new Date() : null };
      }
      const db = (await adminQuery(`select public.block_holds_legacy_readings($1) h`, [s.blockId])).rows[0].h as boolean;
      const blockRow = (await adminQuery(`select mode, apilus_modality, energy_level, machine_frequency from public.session_blocks where id=$1`, [s.blockId])).rows[0];
      expect(blockHoldsLegacyReadings(blockRow, entryRow ? [entryRow] : []), `${c.name}: application vs database`).toBe(db);
      expect(db, c.name).toBe(c.reading);
    }
  });

  it("concurrent saves on one block never deadlock (no 40P01), across reading writes and identity changes in both orders", async () => {
    const S = await seedOn("sw-deadlock");
    for (let round = 0; round < 6; round++) {
      const s = await seedSession(S);
      await adminQuery(`update public.session_blocks set machine_profile_id=$2, machine_mode_key='thermolysis' where id=$1`, [s.blockId, PUR]);
      const ins = () => adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area, mode, thermolysis_intensity_percent) values ($1,$2,'Upper lip','thermo',40)`, [s.sessionId, s.blockId]);
      const chg = (mode: string) => adminQuery(`update public.session_blocks set machine_mode_key=$2 where id=$1`, [s.blockId, mode]);
      const out = await Promise.allSettled([ins(), chg("galvanic"), ins(), chg("blend"), ins(), chg("thermolysis")]);
      for (const r of out) if (r.status === "rejected") expect((r.reason as { code?: string }).code, String((r.reason as Error).message)).not.toBe("40P01");
    }
  });

  it("native MultiPlex readings do NOT freeze the identity (each reading carries its own unit, model and mode; the existing unit correction stays possible)", async () => {
    const S = await seedOn("sw-native");
    const s = await seedSession(S);
    const unit = await unitOf(S.studioId, PUR, 1);
    await adminQuery(`update public.session_blocks set machine_profile_id=$2, studio_machine_id=$3, machine_mode_key='multiplex' where id=$1`, [s.blockId, PUR, unit]);
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`); // a bare reading row; the capture parent is not the subject here
      await q(`insert into public.treatment_setup_readings (studio_id, session_block_id, studio_machine_id, machine_profile_id, machine_profile_version, mode_key, group_key, field_key, value_numeric, native_unit, decimals, observation_source, capture_id)
               values ($1,$2,$3,$4,1,'multiplex','g','slow_duration',2,'s',0,'practitioner-entered',$5)`, [S.studioId, s.blockId, unit, PUR, randomUUID()]);
    });
    expect((await adminQuery(`select public.block_holds_legacy_readings($1) h`, [s.blockId])).rows[0].h).toBe(false);
    expect(await failure(adminQuery(`update public.session_blocks set machine_mode_key='flash' where id=$1`, [s.blockId]))).toBeNull();
  });
});

describe("the down", () => {
  const DOWN_PATH = "supabase/rollbacks/0419_machine_switches.down.sql";

  it("REFUSES while a block holds a Pur identity; nothing is dropped", async () => {
    const S = await seedOn("sw-down");
    const s = await seedSession(S);
    await identity(s.blockId, S.studioId, PUR, null, "thermolysis");
    const e = await failure(adminQuery(readFileSync(DOWN_PATH, "utf8")));
    expect(e?.message).toMatch(/blocks hold an xCell Pur identity/);
    expect((await adminQuery(`select to_regclass('public.studio_machine_models') as t`)).rows[0].t).not.toBeNull();
    expect((await adminQuery(`select md5(prosrc) m from pg_proc where proname='apply_block_machine_identity'`)).rows[0].m).not.toBe("218c39a20344d2effd4d934f702b0338");
  });

  it("drops the registration trigger and its function BEFORE the tables they write (a left-behind trigger would fail the next Senior or Junior registration)", () => {
    const d = readFileSync(DOWN_PATH, "utf8");
    const t = d.indexOf("drop trigger if exists studio_machines_enable_model on public.studio_machines;");
    const f = d.indexOf("drop function if exists public.studio_machines_enable_model_trigger();");
    expect(t).toBeGreaterThan(-1);
    expect(f).toBeGreaterThan(t);
    for (const table of ["studio_machine_setting_events", "studio_machine_default", "studio_machine_models"]) {
      expect(f, table).toBeLessThan(d.indexOf(`drop table if exists public.${table};`));
    }
  });

  it("removes the machine_switches rollout key and restores the 0394 key list exactly, after the tables are gone", () => {
    const d = readFileSync(DOWN_PATH, "utf8");
    const del = d.indexOf("delete from public.platform_rollouts where key = 'machine_switches';");
    expect(del).toBeGreaterThan(d.indexOf("drop table if exists public.studio_machine_models;"));
    expect(d).toContain("add constraint platform_rollouts_key_check check (key in ('charting_new_view_xcell', 'front_desk', 'split_payments'));");
    const prev = readFileSync("supabase/migrations/0394_visit_payment_commands.sql", "utf8");
    expect(prev).toMatch(/'charting_new_view_xcell',\s*'front_desk',\s*'split_payments'/);
  });

  it("restores the previous function body byte for byte (the down text carries it unchanged)", () => {
    const orig = readFileSync("supabase/migrations/0310_block_machine_identity_mode_contract.sql", "utf8");
    const a = orig.indexOf("create or replace function public.apply_block_machine_identity(");
    const body = orig.slice(a, orig.indexOf("$$;", a) + 3);
    expect(readFileSync(DOWN_PATH, "utf8")).toContain(body);
  });
});
