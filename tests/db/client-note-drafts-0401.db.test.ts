import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// Migration 0401 (HON-130): a stale budget Save must not end a NEWER live budget draft. Proven on the real migrated database.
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
    await finalSave(g); // tab A's final Save of G ends it
    expect((await row()).cleared_at).not.toBeNull();
    const first = await draft({ budget_notes: "new edits as H" }, 0, h); // tab A keeps typing: a NEW lifecycle H begins on the tombstone at revision 0
    expect(first.status).toBe("ok");
    await finalSave(g); // tab B's stale final Save, still naming G
    const r = await row();
    expect(r.fields).toEqual({ budget_notes: "new edits as H" });
    expect(r.generation).toBe(h);
    expect(r.cleared_at).toBeNull();
  });
  it("the unchanged paths: the MATCHING generation ends the draft, and NO generation still ends it", async () => {
    await reset();
    const h = randomUUID();
    await draft({ budget_notes: "x" }, 0, h);
    await finalSave(h);
    expect((await row()).fields).toBeNull();
    expect((await row()).cleared_at).not.toBeNull();
    await reset();
    await draft({ budget_notes: "y" }, 0, randomUUID());
    await finalSave(null);
    expect((await row()).fields).toBeNull();
  });
  it("the record itself is saved either way (the trigger never blocks the real Save)", async () => {
    await reset();
    const h = randomUUID();
    await draft({ budget_notes: "live" }, 0, h);
    await finalSave(randomUUID());
    expect((await adminQuery(`select budget_notes from public.client_budget_context where client_id = $1`, [a.clientId])).rows[0].budget_notes).toBe("n");
    expect((await row()).generation).toBe(h);
  });
  it("a Save naming a generation that is neither the live H nor in ended_generations leaves H's text and live state, and still saves the record", async () => {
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
    expect(after.revision).toBe(before.revision); // the live row was not touched at all
    expect(after.ended_generations ?? []).not.toContain(unknown);
    expect((await adminQuery(`select budget_notes from public.client_budget_context where client_id = $1`, [a.clientId])).rows[0].budget_notes).toBe("n");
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
