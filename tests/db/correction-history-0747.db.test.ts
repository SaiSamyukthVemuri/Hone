import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { assertMayMutateFrontDeskRollout } from "./helpers/rollout-mutation-guard";

// PD-P16-01 edge cases beyond Duet's acceptance file: what must NOT be recorded,
// what must be refused, and who may read a correction.
const CREATE_SQL = `select * from public.create_block_with_entry(
  $1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8::text[],$9,$10,$11,$12,$13,$14,$15::jsonb,
  $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`;
const UPDATE_SQL = `select * from public.update_block_with_entry(
  $1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11::text[],$12,$13,$14,$15,$16,$17,$18::jsonb,
  $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`;
type Area = { area: string; laterality: string };
const rows = (areas: Area[]) => JSON.stringify(areas.map((a, i) => ({ ...a, display_order: i })));
type Chart = { areas: Area[]; side: string | null; notes: string; comments: string; chips: string[] };
const BASE: Chart = { areas: [{ area: "chin", laterality: "midline" }, { area: "jaw", laterality: "left" }], side: "left", notes: "sensitive skin", comments: "mild redness", chips: ["redness"] };

let S: SeededStudio;
let other: SeededStudio;
const pass = (c: Chart) => c.areas.map((a) => a.area);
async function chart(c: Chart, as: SeededStudio = S) {
  const session = randomUUID();
  await adminQuery(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
    values ($1,$2,$3,$4,'electrolysis','2026-12-01T15:00:00Z')`, [session, as.studioId, as.clientId, as.practitionerId]);
  const r = await userQuery(as.userId, CREATE_SQL, [session, as.clientId,
    JSON.stringify({ block_name: "Area", mode: "blend", primary_area: c.areas[0].area, side: c.side }), JSON.stringify({ block_notes: c.notes }), rows(c.areas),
    true, c.areas[0].area, pass(c), null, null, "blend", 3, 0.5, c.comments, JSON.stringify(c.chips),
    null, null, 10, null, null, 20, 2, 30, 50, 1.5, 3]);
  return { session, blockId: r.rows[0].block_id as string, entryId: r.rows[0].entry_id as string };
}
async function correct(ids: { session: string; blockId: string; entryId: string }, c: Chart, as: SeededStudio = S) {
  await userQuery(as.userId, UPDATE_SQL, [ids.session, as.clientId, ids.blockId,
    JSON.stringify({ block_name: "Area", mode: "blend", primary_area: c.areas[0].area, side: c.side }), JSON.stringify({ block_notes: c.notes }), rows(c.areas),
    null, true, ids.entryId, c.areas[0].area, pass(c), null, null, "blend", 3, 0.5, c.comments, JSON.stringify(c.chips),
    null, null, 10, null, null, 20, 2, 30, 50, 1.5, 3]);
}
const events = async (...sourceIds: string[]) =>
  (await adminQuery(`select source_table, source_id::text, changed_fields, changes from public.treatment_reading_change_events
     where source_id = any($1::uuid[]) order by occurred_at, id`, [sourceIds])).rows as { source_table: string; source_id: string; changed_fields: string[]; changes: Record<string, { old: { present: boolean; value: unknown }; new: { present: boolean; value: unknown } }> }[];

beforeAll(async () => { S = await seedStudio("p16-0747"); other = await seedStudio("p16-0747-other"); });
afterAll(async () => { await closePool(); });

describe("0747 correction history: what is recorded", () => {
  it("charting a new area writes nothing: its notes are the first value, not a correction", async () => {
    const ids = await chart(BASE);
    expect(await events(ids.blockId, ids.entryId)).toEqual([]);
  });

  it("a save that changes none of the recorded fields writes nothing", async () => {
    const ids = await chart(BASE);
    await correct(ids, BASE);
    expect(await events(ids.blockId, ids.entryId)).toEqual([]);
  });

  it("one corrected comment is one event with that one field, and saving it again adds nothing", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, comments: "no redness" });
    await correct(ids, { ...BASE, comments: "no redness" });
    const all = await events(ids.blockId, ids.entryId);
    expect(all.map((e) => [e.source_table, e.changed_fields])).toEqual([["electrolysis_entries", ["comments"]]]);
  });

  it("a later save that only adds text to a blank field keeps the blank as its old value", async () => {
    const ids = await chart({ ...BASE, comments: "" });
    await correct(ids, { ...BASE, comments: "added the next day" });
    const [e] = await events(ids.entryId);
    expect(e.changes.comments).toEqual({ old: { present: true, value: "" }, new: { present: true, value: "added the next day" } });
  });

  it("adding a pass to a charted area is a first entry, not a correction", async () => {
    const ids = await chart(BASE);
    await userQuery(S.userId, `select * from public.add_electrolysis_pass(p_session_id => $1, p_client_id => $2, p_block_id => $3, p_block_defaults => '{}'::jsonb,
      p_area => 'chin', p_areas_list => array['chin'], p_probe_size => null, p_probe_lot_id => null, p_mode => 'blend', p_intensity => null, p_duration_seconds => null,
      p_pulse_count => 1, p_pulse_delay_seconds => null, p_comments => 'second pass', p_observation_chips => '["redness"]'::jsonb, p_apilus_modality => null,
      p_energy_level => null, p_minutes_performed => 5, p_probe_type => null, p_machine_frequency => null, p_hairs_treated => 4, p_galvanic_ma => 2,
      p_galvanic_duration_seconds => 30, p_thermolysis_intensity_percent => 50, p_thermolysis_duration_seconds => 1.5, p_units_of_lye => 3)`, [ids.session, S.clientId, ids.blockId]);
    const n = await adminQuery(`select count(*)::int n from public.treatment_reading_change_events where session_id = $1`, [ids.session]);
    expect(n.rows[0].n).toBe(0);
  });

  // The app opens such an area from primary_area and side, and sends them back as the first stored set.
  const olderArea = async (side: string | null) => {
    const ids = await chart({ ...BASE, areas: [{ area: "chin", laterality: "not_applicable" }] });
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(`delete from public.session_block_areas where session_block_id = $1`, [ids.blockId]);
      await q(`update public.session_blocks set side = $2, block_notes = null where id = $1`, [ids.blockId, side]);
      await q(`update public.electrolysis_entries set comments = null where id = $1`, [ids.entryId]);
    });
    return ids;
  };
  it.each([[null, "n/a", "not_applicable"], ["n/a", null, "not_applicable"], ["left", "left", "left"], ["center", "center", "midline"]])(
    "an unchanged save of an older area with no stored set (side %s) writes nothing",
    async (stored, sent, laterality) => {
      const ids = await olderArea(stored);
      const same = { ...BASE, areas: [{ area: "chin", laterality }], side: sent, notes: "", comments: "" };
      await correct(ids, same);
      await correct(ids, same);
      expect(await events(ids.blockId, ids.entryId)).toEqual([]);
    },
  );

  it("correcting an older area with no stored set keeps the area it showed as the old value", async () => {
    const ids = await olderArea("left");
    await correct(ids, { ...BASE, areas: [{ area: "neck", laterality: "left" }], side: "left", notes: "", comments: "" });
    const [set] = (await events(ids.blockId)).filter((e) => e.changed_fields.includes("block_areas"));
    expect(set.changes.block_areas.old).toEqual({ present: true, value: [{ area: "chin", laterality: "left" }] });
    expect(set.changes.block_areas.new).toEqual({ present: true, value: [{ area: "neck", laterality: "left" }] });
  });

  it("the area set is one event on the treatment area with the whole ordered set before and after", async () => {
    const ids = await chart(BASE);
    const next = [{ area: "chin", laterality: "midline" }, { area: "neck", laterality: "midline" }];
    await correct(ids, { ...BASE, areas: next });
    const block = (await events(ids.blockId)).filter((e) => e.changed_fields.includes("block_areas"));
    expect(block).toHaveLength(1);
    expect(block[0].source_table).toBe("session_blocks");
    expect(block[0].changes.block_areas).toEqual({
      old: { present: true, value: BASE.areas },
      new: { present: true, value: next },
    });
  });

  it("when two saves overlap, the second records the set the first one saved as its old value", async () => {
    const ids = await chart(BASE);
    const first = [{ area: "neck", laterality: "midline" }];
    const second = [{ area: "cheeks", laterality: "left" }];
    const sql = `select public.update_session_block_with_areas($1,$2,$3,$4::jsonb,$5::jsonb)`;
    const args = (areas: Area[]) => [S.studioId, ids.session, ids.blockId, JSON.stringify({ mode: "blend", primary_area: areas[0].area, side: "left" }), rows(areas)];
    let later: Promise<unknown> = Promise.resolve();
    await asUser(S.userId, async (q) => {
      const pid = (await q(`select pg_backend_pid() pid`)).rows[0].pid as number;
      await q(sql, args(first));
      later = userQuery(S.userId, sql, args(second));
      later.catch(() => {});
      await expect.poll(async () => (await adminQuery(`select count(*)::int n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))`, [pid])).rows[0].n, { timeout: 20_000 }).toBe(1);
    });
    await later;
    const sets = (await events(ids.blockId)).filter((e) => e.changed_fields.includes("block_areas")).map((e) => [e.changes.block_areas.old.value, e.changes.block_areas.new.value]);
    expect(sets).toHaveLength(2);
    expect(sets).toContainEqual([BASE.areas, first]);
    expect(sets).toContainEqual([first, second]);
  });

  it("the same areas in another order, or one side changed, is a correction", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, areas: [BASE.areas[1], BASE.areas[0]] });
    const ids2 = await chart(BASE);
    await correct(ids2, { ...BASE, areas: [BASE.areas[0], { area: "jaw", laterality: "right" }] });
    for (const id of [ids.blockId, ids2.blockId]) {
      expect((await events(id)).some((e) => e.changed_fields.includes("block_areas"))).toBe(true);
    }
  });

  it("a cleared comment and cleared chips keep the old text", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, comments: "", chips: [] });
    const e = (await events(ids.entryId)).find((x) => x.changed_fields.includes("comments"))!;
    expect(e.changes.comments.old).toEqual({ present: true, value: "mild redness" });
    expect(e.changes.observation_chips).toEqual({ old: { present: true, value: ["redness"] }, new: { present: true, value: [] } });
  });

  it("a block note and side change are kept on the treatment area", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, side: "right", notes: "skin fine" });
    const changes = Object.assign({}, ...(await events(ids.blockId)).map((x) => x.changes));
    expect(changes.side).toEqual({ old: { present: true, value: "left" }, new: { present: true, value: "right" } });
    expect(changes.block_notes).toEqual({ old: { present: true, value: "sensitive skin" }, new: { present: true, value: "skin fine" } });
  });
});

describe("0747 correction history: who may write and read it", () => {
  it("a practitioner in another studio sees none of these corrections", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, comments: "edited" });
    const seen = await userQuery(other.userId, `select count(*)::int n from public.treatment_reading_change_events where source_id = any($1::uuid[])`, [[ids.blockId, ids.entryId]]);
    expect(seen.rows[0].n).toBe(0);
    const own = await userQuery(S.userId, `select count(*)::int n from public.treatment_reading_change_events where source_id = any($1::uuid[])`, [[ids.blockId, ids.entryId]]);
    expect(own.rows[0].n).toBeGreaterThan(0);
  });

  it("an update of a recorded field with no practitioner behind it is refused, and the row is unchanged", async () => {
    const ids = await chart(BASE);
    await expect(adminQuery(`update public.electrolysis_entries set comments = 'service edit' where id = $1`, [ids.entryId])).rejects.toThrow(/practitioner/i);
    const row = await adminQuery(`select comments from public.electrolysis_entries where id = $1`, [ids.entryId]);
    expect(row.rows[0].comments).toBe("mild redness");
  });

  it("the area-set recorder cannot be called directly by any API role", async () => {
    const r = await adminQuery(`select r.rolname, has_function_privilege(r.rolname, 'public.record_block_area_set_change(uuid, jsonb)', 'execute') ok
      from pg_roles r where r.rolname in ('anon','authenticated','service_role') order by 1`);
    expect(r.rows).toEqual([{ rolname: "anon", ok: false }, { rolname: "authenticated", ok: false }, { rolname: "service_role", ok: false }]);
  });

  it("recorded corrections can be neither changed nor deleted", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, side: "right" });
    await expect(adminQuery(`update public.treatment_reading_change_events set changes = '{}'::jsonb where source_id = $1`, [ids.blockId])).rejects.toThrow(/immutable/i);
    await expect(adminQuery(`delete from public.treatment_reading_change_events where source_id = $1`, [ids.blockId])).rejects.toThrow(/immutable/i);
    for (const verb of ["update public.treatment_reading_change_events set actor_display_name = 'x'", "delete from public.treatment_reading_change_events", "truncate public.treatment_reading_change_events"]) {
      await expect(asRole("service_role", (q) => q(verb)), verb).rejects.toThrow(/permission denied/i);
    }
  });

  it("deleting behaves as the readings history does: removing an area or visit in the app works and keeps the history, a hard delete is refused", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, comments: "edited" });
    await userQuery(S.userId, `select public.soft_delete_session_block($1,$2,$3,$4)`, [ids.session, S.clientId, ids.blockId, "charted by mistake"]);
    expect(await events(ids.blockId, ids.entryId)).toHaveLength(1);
    await expect(adminQuery(`delete from public.sessions where id = $1`, [ids.session])).rejects.toMatchObject({ code: "23503" });
    expect(await events(ids.blockId, ids.entryId)).toHaveLength(1);
  });
});

describe("0747 correction history: the fields Sam added on 17 Dec", () => {
  it("reaction, caution and numbing notes on a treatment area keep their old and new text", async () => {
    const ids = await chart(BASE);
    const block = (notes: Record<string, unknown>) => JSON.stringify({ block_name: "Area", mode: "blend", primary_area: "chin", side: BASE.side, ...notes });
    const save = (notes: Record<string, unknown>) => userQuery(S.userId, `select public.update_session_block_with_areas($1,$2,$3,$4::jsonb,$5::jsonb)`,
      [S.studioId, ids.session, ids.blockId, block(notes), rows(BASE.areas)]);
    await save({ reaction_type: "mild_redness", reaction_notes: "settled in an hour", caution_for_next_session: true, caution_note: "lower intensity", numbing_status: "used", numbing_notes: "EMLA 30 min" });
    await save({ reaction_type: "mild_redness", reaction_notes: "settled overnight", caution_for_next_session: true, caution_note: "same intensity", numbing_status: "used", numbing_notes: "EMLA 45 min" });
    const changes = Object.assign({}, ...(await events(ids.blockId)).map((x) => x.changes));
    expect(changes.reaction_notes).toEqual({ old: { present: true, value: "settled in an hour" }, new: { present: true, value: "settled overnight" } });
    expect(changes.caution_note).toEqual({ old: { present: true, value: "lower intensity" }, new: { present: true, value: "same intensity" } });
    expect(changes.numbing_notes).toEqual({ old: { present: true, value: "EMLA 30 min" }, new: { present: true, value: "EMLA 45 min" } });
  });

  it("a laser zone and observation notes correction is kept, with who and when", async () => {
    const session = randomUUID();
    await adminQuery(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
      values ($1,$2,$3,$4,'laser','2026-12-01T15:00:00Z')`, [session, S.studioId, S.clientId, S.practitionerId]);
    const entry = (await adminQuery(`insert into public.laser_entries (session_id, zone, observation_notes) values ($1, 'upper lip', 'mild erythema') returning id`, [session])).rows[0].id as string;
    // No API role may update laser_entries today; the recorder must still catch any writer acting for a practitioner.
    await expect(userQuery(S.userId, `update public.laser_entries set zone = 'chin' where id = $1`, [entry])).rejects.toThrow(/permission denied/i);
    await adminTx(async (q) => {
      await q(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: S.userId, role: "authenticated" })]);
      await q(`update public.laser_entries set zone = 'chin', observation_notes = 'no erythema' where id = $1`, [entry]);
    });
    const [e] = (await adminQuery(`select changes, actor_user_id::text actor, occurred_at from public.treatment_reading_change_events where source_id = $1`, [entry])).rows;
    expect(e.changes.zone).toEqual({ old: { present: true, value: "upper lip" }, new: { present: true, value: "chin" } });
    expect(e.changes.observation_notes).toEqual({ old: { present: true, value: "mild erythema" }, new: { present: true, value: "no erythema" } });
    expect(e.actor).toBe(S.userId);
    expect(e.occurred_at).toBeTruthy();
  });
});

describe("0747 correction history: only the studio's clinical staff can read it", () => {
  it("front desk, a deactivated practitioner, another studio and anon read nothing; the studio's practitioner does", async () => {
    const ids = await chart(BASE);
    await correct(ids, { ...BASE, comments: "edited" });
    const ask = `select count(*)::int n from public.treatment_reading_change_events where source_id = any($1::uuid[])`;
    const params = [[ids.blockId, ids.entryId]];
    const member = await seedMember(S, "p16-member");
    const inactive = await seedMember(S, "p16-inactive");
    await adminQuery(`update public.practitioners set active = false where id = $1`, [inactive.practitionerId]);
    const desk = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [desk, `p16-desk-${desk.slice(0, 8)}@harness.local`]);
    let switchedOn = false;
    let enrolled = false;
    try {
      if ((await adminQuery(`select to_regclass('public.studio_front_desk_seats') is not null as gated`)).rows[0].gated) {
        await assertMayMutateFrontDeskRollout(); // refuses a rehearsal or non-pristine stack before the first write
        switchedOn = ((await adminQuery(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'front_desk' and mode = 'off'`)).rowCount ?? 0) > 0;
        enrolled = ((await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('front_desk', $1) on conflict do nothing`, [S.studioId])).rowCount ?? 0) > 0;
        await adminQuery(`insert into public.studio_front_desk_seats (studio_id, seats, source, reason, granted_by_admin)
          select $1, 5, 'pilot', 'fixture: synthetic test studio', 'fixture@harness.local' where not exists (select 1 from public.studio_front_desk_seats where studio_id = $1)`, [S.studioId]);
      }
      await adminQuery(`insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1, $2, 'Front desk', true)`, [S.studioId, desk]);
    } finally {
      if (switchedOn) await adminQuery(`update public.platform_rollouts set mode = 'off', updated_at = now() where key = 'front_desk' and mode = 'pilot'`);
      // Only the enrolment this test made; a refused guard made none, and other suites' fixture enrolments stay.
      if (enrolled) await adminQuery("delete from public.platform_rollout_studios where rollout_key='front_desk' and studio_id = $1", [S.studioId]);
    }
    for (const [who, user] of [["front desk", desk], ["deactivated", inactive.userId], ["other studio", other.userId]] as const) {
      expect((await userQuery(user, ask, params)).rows[0].n, who).toBe(0);
    }
    await expect(asRole("anon", (q) => q(ask, params))).rejects.toThrow(/permission denied/i);
    expect((await userQuery(member.userId, ask, params)).rows[0].n).toBeGreaterThan(0);
    const writers = await adminQuery(`select r.rolname, has_table_privilege(r.rolname, 'public.treatment_reading_change_events', 'insert,update,delete') w
      from pg_roles r where r.rolname in ('anon','authenticated','service_role') order by 1`);
    expect(writers.rows).toEqual([{ rolname: "anon", w: false }, { rolname: "authenticated", w: false }, { rolname: "service_role", w: false }]);
  });
});
