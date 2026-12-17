import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";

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
type Chart = { areas: Area[]; side: string; notes: string; comments: string; chips: string[] };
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

beforeAll(async () => { S = await seedStudio("p16-0542"); other = await seedStudio("p16-0542-other"); });
afterAll(async () => { await closePool(); });

describe("0542 correction history: what is recorded", () => {
  it("a save that changes none of the recorded fields writes nothing", async () => {
    const ids = await chart(BASE);
    await correct(ids, BASE);
    expect(await events(ids.blockId, ids.entryId)).toEqual([]);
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
    const e = (await events(ids.blockId)).find((x) => x.changed_fields.includes("side"))!;
    expect(e.changes.side).toEqual({ old: { present: true, value: "left" }, new: { present: true, value: "right" } });
    expect(e.changes.block_notes).toEqual({ old: { present: true, value: "sensitive skin" }, new: { present: true, value: "skin fine" } });
  });
});

describe("0542 correction history: who may write and read it", () => {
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
  });
});
