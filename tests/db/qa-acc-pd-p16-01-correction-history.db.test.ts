import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";

// Acceptance for PD-P16-01: every correction to a charted visit is kept, not only readings.
// historyFor is the one place these tests read history. Point it at the store OPS builds.
type Change = { field: string; old: unknown; new: unknown; actor: string | null; at: string };
async function historyFor(recordId: string): Promise<Change[]> {
  const rows = (await adminQuery(
    `select changes, actor_user_id::text actor, occurred_at::text at from public.treatment_reading_change_events
      where source_id = $1 order by occurred_at, id`, [recordId])).rows as { changes: Record<string, { old: { value: unknown }; new: { value: unknown } }>; actor: string | null; at: string }[];
  return rows.flatMap((r) => Object.entries(r.changes).map(([field, v]) => ({ field, old: v.old?.value, new: v.new?.value, actor: r.actor, at: r.at })));
}

const CREATE_SQL = `select * from public.create_block_with_entry(
  $1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8::text[],$9,$10,$11,$12,$13,$14,$15::jsonb,
  $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`;
const UPDATE_SQL = `select * from public.update_block_with_entry(
  $1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11::text[],$12,$13,$14,$15,$16,$17,$18::jsonb,
  $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`;
const rows = (areas: string[]) => JSON.stringify(areas.map((a, i) => ({ area: a, laterality: "midline", display_order: i })));

type Chart = { areas: string[]; side: string; notes: string; comments: string; chips: string[] };
const FIRST: Chart = { areas: ["chin", "jaw"], side: "left", notes: "sensitive skin", comments: "mild redness", chips: [] };

let S: SeededStudio;
async function chart(c: Chart) {
  const session = randomUUID();
  await adminQuery(`insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, started_at)
    values ($1,$2,$3,$4,'electrolysis','2026-10-06T15:00:00Z')`, [session, S.studioId, S.clientId, S.practitionerId]);
  const r = await userQuery(S.userId, CREATE_SQL, [session, S.clientId,
    JSON.stringify({ block_name: "Area", mode: "blend", primary_area: c.areas[0], side: c.side }), JSON.stringify({ block_notes: c.notes }), rows(c.areas),
    true, c.areas[0], c.areas, null, null, "blend", 3, 0.5, c.comments, JSON.stringify(c.chips),
    null, null, 10, null, null, 20, 2, 30, 50, 1.5, 3]);
  return { session, blockId: r.rows[0].block_id as string, entryId: r.rows[0].entry_id as string };
}
async function correct(ids: { session: string; blockId: string; entryId: string }, c: Chart) {
  await userQuery(S.userId, UPDATE_SQL, [ids.session, S.clientId, ids.blockId,
    JSON.stringify({ block_name: "Area", mode: "blend", primary_area: c.areas[0], side: c.side }), JSON.stringify({ block_notes: c.notes }), rows(c.areas),
    null, true, ids.entryId, c.areas[0], c.areas, null, null, "blend", 3, 0.5, c.comments, JSON.stringify(c.chips),
    null, null, 10, null, null, 20, 2, 30, 50, 1.5, 3]);
}
const fieldsChanged = async (...ids: string[]) => new Set((await Promise.all(ids.map(historyFor))).flat().map((c) => c.field));

beforeAll(async () => { S = await seedStudio("qa-acc-p16"); });
afterAll(async () => { await closePool(); });

describe("PD-P16-01 acceptance: comprehensive clinical correction history", () => {
  it("changing the areas on a recorded pass is kept with its old and new value", async () => {
    const ids = await chart(FIRST);
    await correct(ids, { ...FIRST, areas: ["chin"] });
    const h = (await historyFor(ids.entryId)).find((c) => c.field === "areas");
    expect(h).toMatchObject({ old: ["chin", "jaw"], new: ["chin"] });
  });

  it("changing the pass comments and reaction chips is kept", async () => {
    const ids = await chart(FIRST);
    await correct(ids, { ...FIRST, comments: "no redness", chips: ["swelling"] });
    const f = await fieldsChanged(ids.entryId);
    expect(f.has("comments")).toBe(true);
    expect(f.has("observation_chips")).toBe(true);
  });

  it("changing the treatment area's side, notes and area set is kept", async () => {
    const ids = await chart(FIRST);
    await correct(ids, { ...FIRST, side: "right", notes: "skin fine", areas: ["chin", "neck"] });
    const f = await fieldsChanged(ids.blockId, ids.entryId);
    expect(f.has("side")).toBe(true);
    expect(f.has("block_notes")).toBe(true);
    expect([...f].some((x) => x === "areas" || x === "block_areas")).toBe(true);
  });

  it("every kept correction says who made it and when", async () => {
    const ids = await chart(FIRST);
    await correct(ids, { ...FIRST, comments: "updated" });
    const h = await historyFor(ids.entryId);
    expect(h.length).toBeGreaterThan(0);
    for (const c of h) {
      expect(c.actor).toBe(S.userId);
      expect(c.at).toBeTruthy();
    }
  });
});
