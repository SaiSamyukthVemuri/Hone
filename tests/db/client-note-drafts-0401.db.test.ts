import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
let a: SeededStudio;
const SAVE = `select * from public.save_client_note_draft($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`;
const BUDGET = `select public.upsert_client_budget_context($1, 'somewhat_limited', 'n', $2)`;
beforeAll(async () => {
  a = await seedStudio("nd0401-a");
  await adminQuery(`insert into public.client_note_draft_enabled_studios (studio_id) values ($1) on conflict do nothing`, [a.studioId]);
});
afterAll(async () => {
  await closePool();
});
const draft = (fields: object, rev: number, generation: string) =>
  asUser(a.userId, async (q) => (await q(SAVE, [a.studioId, a.clientId, "budget", "current", JSON.stringify(fields), rev, randomUUID(), generation])).rows[0]);
const row = async () =>
  (await adminQuery(`select * from public.client_note_drafts where client_id = $1 and practitioner_id = $2 and kind = 'budget' and target = 'current'`, [a.clientId, a.practitionerId])).rows[0];
const finalSave = (generation: string | null) => asUser(a.userId, (q) => q(BUDGET, [a.clientId, generation]));
async function reset() {
  await adminQuery(`delete from public.client_note_drafts where studio_id = $1`, [a.studioId]);
  await adminQuery(`delete from public.client_budget_context where client_id = $1`, [a.clientId]);
}
describe("0401: the budget clear trigger leaves a live draft of a DIFFERENT generation alone", () => {
  it("G saves, H autosaves, a stale G Save follows: H's text survives and H is still live", async () => {
    await reset();
    const [g, h] = [randomUUID(), randomUUID()];
    await draft({ budget_notes: "from G" }, 0, g);
    await finalSave(g);
    expect((await row()).cleared_at).not.toBeNull();
    const first = await draft({ budget_notes: "new edits as H" }, 0, h);
    expect(first.status).toBe("ok");
    await finalSave(g);
    const r = await row();
    expect(r.fields).toEqual({ budget_notes: "new edits as H" });
    expect(r.generation).toBe(h);
    expect(r.cleared_at).toBeNull();
  });
  it("r2: a budget Save naming NO generation ends nothing and creates no tombstone", async () => {
    await reset();
    const g = randomUUID();
    await draft({ budget_notes: "y" }, 0, g);
    const before = await row();
    await finalSave(null);
    const r = await row();
    expect(r.fields).toEqual({ budget_notes: "y" });
    expect(r.generation).toBe(g);
    expect(r.cleared_at).toBeNull();
    expect(r.revision).toBe(before.revision);
    expect(r.ended_generation).toBeNull();
    await reset();
    await finalSave(null);
    expect(await row()).toBeUndefined();
  });
  it("the record itself is saved either way (the trigger never blocks the real Save)", async () => {
    await reset();
    const h = randomUUID();
    await draft({ budget_notes: "live" }, 0, h);
    await finalSave(randomUUID());
    expect((await adminQuery(`select budget_notes from public.client_budget_context where client_id = $1`, [a.clientId])).rows[0].budget_notes).toBe("n");
    expect((await row()).generation).toBe(h);
  });
  it("a Save naming a generation that is neither the live H nor in ended_generations leaves H's text, generation and revision, remembers the submitted one as ended, and still saves the record", async () => {
    await reset();
    const h = randomUUID();
    const unknown = randomUUID();
    await draft({ budget_notes: "H text" }, 0, h);
    const before = await row();
    expect(before.ended_generations ?? []).not.toContain(unknown);
    await finalSave(unknown);
    const after = await row();
    expect(after.fields).toEqual({ budget_notes: "H text" });
    expect(after.generation).toBe(h);
    expect(after.cleared_at).toBeNull();
    expect(after.revision).toBe(before.revision);
    expect(after.ended_generations).toContain(unknown);
    expect((await adminQuery(`select budget_notes from public.client_budget_context where client_id = $1`, [a.clientId])).rows[0].budget_notes).toBe("n");
  });
  it("Codex P2: G and H start before either autosaves; H lands first, G's Save preserves H, H is then saved: a late G autosave at revision 0 is refused", async () => {
    await reset();
    const [g, h] = [randomUUID(), randomUUID()];
    expect((await draft({ budget_notes: "H first" }, 0, h)).status).toBe("ok");
    await finalSave(g);
    expect((await row()).fields).toEqual({ budget_notes: "H first" });
    expect((await row()).ended_generations).toContain(g);
    await finalSave(h);
    expect((await row()).fields).toBeNull();
    const late = await draft({ budget_notes: "G text, already saved" }, 0, g);
    expect(late.status).toBe("cleared");
    const r = await row();
    expect(r.fields).toBeNull();
    expect(r.cleared_at).not.toBeNull();
  });
  it("Privacy (retention): a stale Save, even a series each naming a FRESH uuid, never moves updated_at or expires_at on the live row; an ordinary autosave still refreshes both", async () => {
    await reset();
    const h = randomUUID();
    await draft({ budget_notes: "live" }, 0, h);
    await adminQuery(`alter table public.client_note_drafts disable trigger user`);
    await adminQuery(`update public.client_note_drafts set updated_at = now() - interval '7 days', expires_at = now() + interval '7 days' where client_id = $1 and kind = 'budget'`, [a.clientId]);
    await adminQuery(`alter table public.client_note_drafts enable trigger user`);
    const before = await row();
    for (let i = 0; i < 4; i++) await finalSave(randomUUID());
    const after = await row();
    expect(after.updated_at).toEqual(before.updated_at);
    expect(after.expires_at).toEqual(before.expires_at);
    expect(after.fields).toEqual({ budget_notes: "live" });
    expect(after.ended_generations).toHaveLength(4);
    await finalSave(after.ended_generations[0]);
    expect((await row()).ended_generations).toEqual(after.ended_generations);
    await adminQuery(`alter table public.client_note_drafts disable trigger user`);
    await adminQuery(`update public.client_note_drafts set updated_at = now() - interval '15 days' where client_id = $1 and kind = 'budget'`, [a.clientId]);
    await adminQuery(`alter table public.client_note_drafts enable trigger user`);
    for (let i = 0; i < 3; i++) await finalSave(randomUUID());
    await adminQuery(`select public.sweep_client_note_drafts()`);
    expect(await row()).toBeUndefined();
  });
  it("an ordinary autosave (an edit) still refreshes updated_at and expires_at", async () => {
    await reset();
    const h = randomUUID();
    await draft({ budget_notes: "v1" }, 0, h);
    await adminQuery(`alter table public.client_note_drafts disable trigger user`);
    await adminQuery(`update public.client_note_drafts set updated_at = now() - interval '7 days', expires_at = now() + interval '7 days' where client_id = $1 and kind = 'budget'`, [a.clientId]);
    await adminQuery(`alter table public.client_note_drafts enable trigger user`);
    const before = await row();
    expect((await draft({ budget_notes: "v2" }, before.revision, h)).status).toBe("ok");
    const after = await row();
    expect(new Date(after.updated_at).getTime()).toBeGreaterThan(new Date(before.updated_at).getTime() + 6 * 86_400_000);
    expect(new Date(after.expires_at).getTime()).toBeGreaterThan(new Date(before.expires_at).getTime() + 6 * 86_400_000);
  });
  it("the function keeps its definer, pinned search_path and no privilege for public, anon, authenticated or service_role", async () => {
    const f = (await adminQuery(`select p.prosecdef, p.proconfig::text as cfg, p.proacl::text as acl from pg_proc p where p.oid = 'public.client_note_drafts_clear_on_budget()'::regprocedure`)).rows[0];
    expect(f.prosecdef).toBe(true);
    expect(f.cfg).toContain("search_path=");
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect((await adminQuery(`select has_function_privilege($1, 'public.client_note_drafts_clear_on_budget()', 'execute') as ok`, [role])).rows[0].ok).toBe(false);
    }
  });
});
const NOTE_RPC = `select public.add_client_clinical_note($1, 'consultation', $2, '{}'::text[], null, null, $3) as id`;
const noteDraft = (fields: object, rev: number, generation: string) =>
  asUser(a.userId, async (q) => (await q(SAVE, [a.studioId, a.clientId, "consultation", "new", JSON.stringify(fields), rev, randomUUID(), generation])).rows[0]);
const noteRow = async () =>
  (await adminQuery(`select * from public.client_note_drafts where client_id = $1 and practitioner_id = $2 and kind = 'consultation' and target = 'new'`, [a.clientId, a.practitionerId])).rows[0];
const noteSave = (body: string, generation: string | null) => asUser(a.userId, (q) => q(NOTE_RPC, [a.clientId, body, generation]));
const wipeNotes = () => adminQuery(`delete from public.client_note_drafts where studio_id = $1`, [a.studioId]);
describe("0401 r2: the NOTE clear trigger ends only the draft whose generation the Save names", () => {
  it("retention: a stale note Save never moves updated_at or expires_at on the live row", async () => {
    await wipeNotes();
    await noteDraft({ body: "live" }, 0, randomUUID());
    await adminQuery(`alter table public.client_note_drafts disable trigger user`);
    await adminQuery(`update public.client_note_drafts set updated_at = now() - interval '7 days', expires_at = now() + interval '7 days' where client_id = $1 and kind = 'consultation'`, [a.clientId]);
    await adminQuery(`alter table public.client_note_drafts enable trigger user`);
    const before = await noteRow();
    for (let i = 0; i < 3; i++) await noteSave(`stale ${i}`, randomUUID());
    const after = await noteRow();
    expect(after.updated_at).toEqual(before.updated_at);
    expect(after.expires_at).toEqual(before.expires_at);
    expect(after.ended_generations).toHaveLength(3);
  });
  it("the note function keeps its definer, pinned search_path and no privilege for public, anon, authenticated or service_role", async () => {
    const f = (await adminQuery(`select p.prosecdef, p.proconfig::text as cfg from pg_proc p where p.oid = 'public.client_note_drafts_clear_on_note()'::regprocedure`)).rows[0];
    expect(f.prosecdef).toBe(true);
    expect(f.cfg).toContain("search_path=");
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect((await adminQuery(`select has_function_privilege($1, 'public.client_note_drafts_clear_on_note()', 'execute') as ok`, [role])).rows[0].ok).toBe(false);
    }
  });
});
