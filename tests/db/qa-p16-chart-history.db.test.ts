import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";

// QA Phase 16: clinical charting history. Later edits must not rewrite what an
// earlier visit recorded. Synthetic data only, local database only.

const CREATE_SQL = `select * from public.create_block_with_entry(
  $1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8::text[],$9,$10,$11,$12,$13,$14,$15::jsonb,
  $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`;
const UPDATE_SQL = `select * from public.update_block_with_entry(
  $1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11::text[],$12,$13,$14,$15,$16,$17,$18::jsonb,
  $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`;

type R = {
  mode: string | null; pulse: number; delay: number | null; comments: string | null;
  energy: number | null; minutes: number | null; freq: string | null; hairs: number | null;
  galvMa: number | null; galvDur: number | null; thermInt: number | null; thermDur: number | null; lye: number | null;
};
const BASE: R = { mode: "blend", pulse: 3, delay: 0.5, comments: "first visit", energy: null, minutes: 12,
  freq: null, hairs: 40, galvMa: 2.5, galvDur: 30, thermInt: 55, thermDur: 1.5, lye: 4 };

let S: SeededStudio;
async function newSession(startedAt: string) {
  const id = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
     values ($1,$2,$3,$4,'electrolysis',$5)`, [id, S.studioId, S.clientId, S.practitionerId, startedAt]);
  return id;
}
async function createArea(session: string, areas: string[], r: R, blockMore: Record<string, unknown> = {}) {
  const res = await userQuery(S.userId, CREATE_SQL, [
    session, S.clientId, JSON.stringify({ block_name: "Area", mode: r.mode, primary_area: areas[0], ...blockMore }),
    JSON.stringify({}), JSON.stringify(areas.map((a, i) => ({ area: a, laterality: "midline", display_order: i }))),
    true, areas[0], areas, null, null, r.mode, r.pulse, r.delay, r.comments, JSON.stringify([]),
    null, r.energy, r.minutes, null, r.freq, r.hairs, r.galvMa, r.galvDur, r.thermInt, r.thermDur, r.lye]);
  return { blockId: res.rows[0].block_id as string, entryId: res.rows[0].entry_id as string };
}
async function editArea(session: string, ids: { blockId: string; entryId: string }, areas: string[], areasList: string[], r: R) {
  await userQuery(S.userId, UPDATE_SQL, [
    session, S.clientId, ids.blockId, JSON.stringify({ block_name: "Area", mode: r.mode, primary_area: areas[0] }),
    JSON.stringify({}), JSON.stringify(areas.map((a, i) => ({ area: a, laterality: "midline", display_order: i }))),
    null, true, ids.entryId, areas[0], areasList, null, null, r.mode, r.pulse, r.delay, r.comments,
    JSON.stringify([]), null, r.energy, r.minutes, null, r.freq, r.hairs, r.galvMa, r.galvDur, r.thermInt, r.thermDur, r.lye]);
}
const rowOf = async (table: string, id: string) =>
  (await adminQuery(`select to_jsonb(t) - 'updated_at' j from public.${table} t where id=$1`, [id])).rows[0].j as Record<string, unknown>;
const sessionBytes = async (session: string) =>
  (await adminQuery(
    `select jsonb_build_object(
       'session', (select to_jsonb(s) from public.sessions s where s.id=$1),
       'blocks', (select jsonb_agg(to_jsonb(b) order by b.id) from public.session_blocks b where b.session_id=$1),
       'areas', (select jsonb_agg(to_jsonb(a) order by a.id) from public.session_block_areas a
                  join public.session_blocks b on b.id=a.session_block_id where b.session_id=$1),
       'entries', (select jsonb_agg(to_jsonb(e) order by e.id) from public.electrolysis_entries e where e.session_id=$1)) j`,
    [session])).rows[0].j;

beforeAll(async () => { S = await seedStudio("qa-p16"); });
afterAll(async () => { await closePool(); });

describe("QA-P16 chart history", () => {
  it("CHART-P16-01 (database half): an edit that sends the whole area set keeps every area on the recorded pass", async () => {
    const s1 = await newSession("2026-11-02T15:00:00Z");
    const ids = await createArea(s1, ["chin", "jaw"], BASE);
    expect((await rowOf("electrolysis_entries", ids.entryId)).areas).toEqual(["chin", "jaw"]);
    await editArea(s1, ids, ["chin", "jaw"], ["chin", "jaw"], { ...BASE, comments: "fixed typo" });
    const after = await rowOf("electrolysis_entries", ids.entryId);
    expect(after.comments).toBe("fixed typo");
    expect(after.areas).toEqual(["chin", "jaw"]);
  });

  it("reading corrections on a past visit can be replayed back to what was first recorded", async () => {
    const s1 = await newSession("2026-10-05T15:00:00Z");
    const ids = await createArea(s1, ["upper_lip"], BASE);
    const original = await rowOf("electrolysis_entries", ids.entryId);
    let cur = BASE;
    const edits: Partial<R>[] = [{ thermInt: 60 }, { galvMa: 3, lye: 5 }, { hairs: 42, minutes: 14 }, { thermInt: 58, delay: 0.75 }];
    for (const e of edits) { cur = { ...cur, ...e }; await editArea(s1, ids, ["upper_lip"], ["upper_lip"], cur); }
    const events = (await adminQuery(
      `select changes from public.treatment_reading_change_events where source_id=$1 order by occurred_at desc, id desc`,
      [ids.entryId])).rows.map((r) => r.changes as Record<string, { old: { present: boolean; value: unknown } }>);
    expect(events.length).toBe(edits.length);
    const replay: Record<string, unknown> = { ...(await rowOf("electrolysis_entries", ids.entryId)) };
    for (const ch of events) for (const [k, v] of Object.entries(ch)) replay[k] = v.old.present ? v.old.value : null;
    for (const k of ["thermolysis_intensity_percent", "galvanic_ma", "units_of_lye", "hairs_treated", "minutes_performed", "pulse_delay_seconds"])
      expect(Number(replay[k])).toBe(Number(original[k]));
  });

  it("charting and correcting a later visit leaves the earlier visit byte-identical", async () => {
    const s1 = await newSession("2026-09-07T15:00:00Z");
    await createArea(s1, ["chin", "neck"], BASE);
    const before = await sessionBytes(s1);
    const s2 = await newSession("2026-09-21T15:00:00Z");
    const ids2 = await createArea(s2, ["chin", "neck"], BASE);
    await editArea(s2, ids2, ["chin"], ["chin"], { ...BASE, thermInt: 70, comments: "later visit" });
    expect(await sessionBytes(s1)).toEqual(before);
  });

  it("editing an inventory lot number later does not rewrite the lot a past visit recorded", async () => {
    const s1 = await newSession("2026-08-03T15:00:00Z");
    const ids = await createArea(s1, ["brow"], BASE, { probe_lot_number: "LOT-AAA" });
    const item = randomUUID();
    await adminQuery(
      `insert into public.record_keeping_sterile_items (id, studio_id, date_purchased, item_description, lot_number, created_by_practitioner_id)
       values ($1,$2,'2026-07-01','Synthetic probes','LOT-AAA',$3)`, [item, S.studioId, S.practitionerId]);
    await userQuery(S.userId, `update public.record_keeping_sterile_items set lot_number='LOT-BBB' where id=$1`, [item]);
    expect((await rowOf("session_blocks", ids.blockId)).probe_lot_number).toBe("LOT-AAA");
  });
});
