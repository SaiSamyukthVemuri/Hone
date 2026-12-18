import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { adminQuery, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";

const CREATE_SQL = `select * from public.create_block_with_entry(
  $1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8::text[],$9,$10,$11,$12,$13,$14,$15::jsonb,
  $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`;
const UPDATE_SQL = `select * from public.update_block_with_entry(
  $1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11::text[],$12,$13,$14,$15,$16,$17,$18::jsonb,
  $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`;
const PASS_SQL = `select * from public.add_electrolysis_pass(
  $1,$2,$3,$4::jsonb,$5,$6::text[],$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`;
const ELIGIBILITY = readFileSync(path.resolve(__dirname, "../../docs/qa/p16-repair-eligibility.sql"), "utf8")
  .replaceAll(":'defect_since'", "$1");

let S: SeededStudio;
const areaRows = (areas: string[]) => JSON.stringify(areas.map((a, i) => ({ area: a, laterality: "midline", display_order: i })));
async function newSession() {
  const id = randomUUID();
  await adminQuery(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
    values ($1,$2,$3,$4,'electrolysis','2026-11-02T15:00:00Z')`, [id, S.studioId, S.clientId, S.practitionerId]);
  return id;
}
async function create(session: string, areas: string[], withEntry = true) {
  const r = await userQuery(S.userId, CREATE_SQL, [session, S.clientId,
    JSON.stringify({ block_name: "Area", mode: "blend", primary_area: areas[0] }), "{}", areaRows(areas),
    withEntry, withEntry ? areas[0] : null, withEntry ? areas : null, null, null, "blend", 3, 0.5, null, "[]",
    null, null, 10, null, null, 20, 2, 30, 50, 1.5, 3]);
  return { blockId: r.rows[0].block_id as string, entryId: r.rows[0].entry_id as string | null };
}
async function save(session: string, blockId: string, entryId: string, blockAreas: string[], passAreas: string[]) {
  await userQuery(S.userId, UPDATE_SQL, [session, S.clientId, blockId,
    JSON.stringify({ block_name: "Area", mode: "blend", primary_area: blockAreas[0] }), "{}", areaRows(blockAreas),
    null, true, entryId, blockAreas[0], passAreas, null, null, "blend", 3, 0.5, "edited", "[]",
    null, null, 10, null, null, 20, 2, 30, 50, 1.5, 3]);
}
async function pass(session: string, blockId: string, areas: string[]) {
  const r = await userQuery(S.userId, PASS_SQL, [session, S.clientId, blockId, null, areas[0], areas, null, null, "blend",
    null, null, 3, 0.5, null, "[]", null, null, 10, null, null, 20, 2, 30, 50, 1.5, 3]);
  return r.rows[0].entry_id as string;
}
const classify = async (since: string) => {
  const rows = (await adminQuery(ELIGIBILITY, [since])).rows as { entry_id: string; class: string; repair_areas: string[] | null }[];
  return new Map(rows.map((r) => [r.entry_id, r]));
};

beforeAll(async () => { S = await seedStudio("qa-p16-repair"); });
afterAll(async () => { await closePool(); });

describe("QA-P16 repair eligibility for single-area passes under a multi-area treatment area", () => {
  it("separates the defect from every legitimate single-area pass", async () => {
    const s = await newSession();
    // 1. Defect: created together with chin+jaw, then saved through the old editor payload.
    const d = await create(s, ["chin", "jaw"]);
    await save(s, d.blockId, d.entryId!, ["chin", "jaw"], ["chin"]);
    // 2. Legitimate: "Add another pass" for chin only, second pass in a chin+jaw area.
    const a = await create(s, ["chin", "jaw"]);
    const added = await pass(s, a.blockId, ["chin"]);
    // 3. Legitimate: neck+chin area, first pass added by hand for chin only, which is not the area the old editor writes.
    const o = await create(s, ["neck", "chin"], false);
    const other = await pass(s, o.blockId, ["chin"]);
    // 4. Ambiguous: area created empty-handed, first pass added later for chin, then saved in the old editor.
    const r = await create(s, ["chin", "jaw"], false);
    const review = await pass(s, r.blockId, ["chin"]);
    await save(s, r.blockId, review, ["chin", "jaw"], ["chin"]);

    const got = await classify("2026-08-02T00:00:00Z");
    expect(got.get(d.entryId!)).toMatchObject({ class: "repair_recommended", repair_areas: ["chin", "jaw"] });
    expect(got.get(added)).toMatchObject({ class: "legitimate_added_pass", repair_areas: null });
    expect(got.get(other)).toMatchObject({ class: "legitimate_other_area", repair_areas: null });
    expect(got.get(review)).toMatchObject({ class: "needs_practitioner_review", repair_areas: null });
  });

  it("an area set widened later, with the pass untouched, is never a recommended repair (no evidence of loss)", async () => {
    const s = await newSession();
    const w = await create(s, ["chin"]);
    await userQuery(S.userId, `select public.update_session_block_with_areas($1,$2,$3,$4::jsonb,$5::jsonb)`,
      [S.studioId, s, w.blockId, JSON.stringify({ block_name: "Area", mode: "blend", primary_area: "chin" }), areaRows(["chin", "jaw"])]);
    expect((await classify("2026-08-02T00:00:00Z")).get(w.entryId!)).toMatchObject({ class: "needs_practitioner_review", repair_areas: null });
  });

  it("recommends a repair only from the recorded list the pass lost, never from the area set", async () => {
    const s = await newSession();
    const d = await create(s, ["chin", "jaw"]);
    await save(s, d.blockId, d.entryId!, ["chin", "jaw", "neck"], ["chin"]);
    expect((await classify("2026-08-02T00:00:00Z")).get(d.entryId!)).toMatchObject({ class: "repair_recommended", repair_areas: ["chin", "jaw"] });
  });

  it("evidence superseded by a later area correction is never a recommended repair", async () => {
    const s = await newSession();
    const d = await create(s, ["chin", "jaw"]);
    await save(s, d.blockId, d.entryId!, ["chin", "jaw"], ["chin"]);
    await save(s, d.blockId, d.entryId!, ["neck", "shoulder"], ["neck"]);
    expect((await classify("2026-08-02T00:00:00Z")).get(d.entryId!)).toMatchObject({ class: "needs_practitioner_review", repair_areas: null });
  });

  it("a pass that was never re-saved, or last saved before the defect shipped, is not repaired", async () => {
    const s = await newSession();
    const n = await create(s, ["chin", "jaw"], false);
    const untouched = await pass(s, n.blockId, ["chin"]);
    const d = await create(s, ["lip", "chin"]);
    await save(s, d.blockId, d.entryId!, ["lip", "chin"], ["lip"]);
    const future = await classify("2099-01-01T00:00:00Z");
    expect(future.get(untouched)?.class).toBe("not_touched_by_defect");
    expect(future.get(d.entryId!)).toMatchObject({ class: "saved_before_defect", repair_areas: null });
  });

  it("with the Phase 16 fix the same save no longer produces a candidate", async () => {
    const s = await newSession();
    const d = await create(s, ["chin", "jaw"]);
    await save(s, d.blockId, d.entryId!, ["chin", "jaw"], ["chin", "jaw"]);
    expect((await classify("2026-08-02T00:00:00Z")).has(d.entryId!)).toBe(false);
  });
});
