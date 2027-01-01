// A visit deleted in one tab takes no entry from another tab that still shows it.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminQuery, closePool, seedSession, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { form, signedIn } from "./helpers/signed-in-actions";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: async () => (await import("./helpers/signed-in-actions")).userClient() }));
vi.mock("@/lib/supabase/admin-server", async () => ({ createAdminClient: (await import("./helpers/signed-in-actions")).serviceClient }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<object>()), getCurrentPractitionerWithStudio: (await import("./helpers/signed-in-actions")).currentPractitioner }));

const DELETED = "This visit was deleted, so this was not saved. Copy any text you want to keep before you leave this page.";
const actions = () => import("@/app/(app)/clients/[id]/sessions/[sessionId]/actions");
type Visit = { sessionId: string; blockId: string; entryId: string; laserId: string };
let A: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("deleted-visit-entry");
  Object.assign(signedIn, { userId: A.userId, studioId: A.studioId });
});
afterAll(closePool);

async function visit(): Promise<Visit> {
  const s = await seedSession(A);
  const entryId = (await adminQuery(`insert into public.electrolysis_entries (session_id, block_id, area) values ($1,$2,'jaw') returning id`, [s.sessionId, s.blockId])).rows[0].id;
  const laserId = (await adminQuery(`insert into public.laser_entries (session_id, zone) values ($1,'jaw') returning id`, [s.sessionId])).rows[0].id;
  return { ...s, entryId, laserId };
}
const remove = (v: Visit) => userQuery(A.userId, `select public.soft_delete_session($1,$2,$3)`, [v.sessionId, A.clientId, "synthetic removed in another tab"]);
const shownStart = async (v: Visit) => (await adminQuery(`select to_json(started_at)#>>'{}' t from public.sessions where id = $1`, [v.sessionId])).rows[0].t as string;
async function stored(v: Visit) {
  return (await adminQuery(
    `select to_jsonb(s) - 'updated_at' as visit,
            (select jsonb_agg(to_jsonb(e) order by e.id) from public.electrolysis_entries e where e.session_id = s.id) as passes,
            (select jsonb_agg(to_jsonb(l) order by l.id) from public.laser_entries l where l.session_id = s.id) as laser
       from public.sessions s where s.id = $1`, [v.sessionId])).rows[0];
}
const ids = (v: Visit) => ({ session_id: v.sessionId, client_id: A.clientId });

const WRITES: Array<[string, (v: Visit, start: string) => Promise<unknown>]> = [
  ["a next-visit note", async (v) => (await actions()).updateNextSessionNoteAction(form({ ...ids(v), next_session_note: "typed in the old tab", expected_next_session_note: "" }))],
  ["an electrolysis pass", async (v) => (await actions()).addElectrolysisEntryAction(form({ ...ids(v), block_id: v.blockId, mode: "thermo", areas: '["jaw"]', hairs_treated: "12" }))],
  ["a laser entry", async (v) => (await actions()).addLaserEntryAction(form({ ...ids(v), zone: "chin" }))],
  ["a new start time", async (v, start) => (await actions()).editSessionStartedAtAction(form({ ...ids(v), new_started_at: "2026-11-02T15:00:00.000Z", expected_started_at: start }))],
  ["who performed it", async (v) => (await actions()).updateSessionPerformerAction(form({ ...ids(v), performer_id: A.practitionerId, expected_performer_id: "" }))],
  ["removing an electrolysis pass", async (v) => (await actions()).deleteElectrolysisEntryAction(form({ ...ids(v), id: v.entryId }))],
  ["removing a laser pass", async (v) => (await actions()).deleteLaserEntryAction(form({ ...ids(v), id: v.laserId }))],
  ["a price", async (v) => (await actions()).updateSessionPriceAction(form({ ...ids(v), price_dollars: "80" })).catch((e: Error) => ({ ok: false, error: e.message }))],
];

describe("a visit deleted in one tab, still open in another", () => {
  it.each(WRITES)("refuses %s and stores nothing", async (_label, write) => {
    const v = await visit();
    const start = await shownStart(v);
    await remove(v);
    const before = await stored(v);
    expect(await write(v, start)).toMatchObject({ ok: false, error: DELETED });
    expect(await stored(v)).toEqual(before);
  });

  it.each(WRITES)("still takes %s on a live visit", async (_label, write) => {
    const v = await visit();
    const before = await stored(v);
    const answer = (await write(v, await shownStart(v))) as { ok?: boolean } | undefined;
    expect(answer?.ok ?? true, JSON.stringify(answer)).toBe(true);
    expect(await stored(v)).not.toEqual(before);
  });

  it("answers a repeated delete plainly", async () => {
    const v = await visit();
    await remove(v);
    expect(await (await actions()).softDeleteSessionAction(form({ ...ids(v), delete_reason: "synthetic second delete" }))).toEqual({ ok: false, error: "This session has already been removed." });
  });

  it("does not tell another studio that a visit was deleted", async () => {
    const other = await seedStudio("deleted-visit-other");
    const s = await seedSession(other);
    await userQuery(other.userId, `select public.soft_delete_session($1,$2,$3)`, [s.sessionId, other.clientId, "synthetic removed elsewhere"]);
    await expect((await actions()).updateNextSessionNoteAction(form({ session_id: s.sessionId, client_id: other.clientId, next_session_note: "x" }))).rejects.toThrow("Session not found.");
  });
});
