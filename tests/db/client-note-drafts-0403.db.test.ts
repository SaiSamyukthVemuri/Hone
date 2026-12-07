import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// Migration 0403 (HON-130, Codex P2 on 0399 line 226): the live-draft cap must not refuse an insert for a key that already has a row, so a
// lost-acknowledgement retry at exactly the cap still reaches the same-writer acknowledgement. Proven on the real migrated database.
let a: SeededStudio;
const SAVE = `select * from public.save_client_note_draft($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`;
const save = (fields: object, rev: number, writer: string, generation: string, kind = "consultation", target = "new") =>
  asUser(a.userId, async (q) => (await q(SAVE, [a.studioId, a.clientId, kind, target, JSON.stringify(fields), rev, writer, generation])).rows[0]);
const liveCount = async () =>
  (await adminQuery(`select count(*)::int n from public.client_note_drafts where practitioner_id = $1 and cleared_at is null`, [a.practitionerId])).rows[0].n as number;

beforeAll(async () => {
  a = await seedStudio("nd0403-a");
  await adminQuery(`insert into public.client_note_draft_enabled_studios (studio_id) values ($1) on conflict do nothing`, [a.studioId]);
});
afterAll(async () => {
  await closePool();
});

/** Makes the practitioner hold exactly `n` LIVE drafts on OTHER clients (synthetic), and returns those client ids for cleanup. */
async function fillTo(n: number): Promise<string[]> {
  const ids = (await adminQuery(
    `insert into public.clients (id, studio_id, name, email) select gen_random_uuid(), $1, 'cap0403 ' || g, 'cap0403-' || g || '@harness.local' from generate_series(1, $2::int) g returning id`,
    [a.studioId, n],
  )).rows.map((r) => r.id as string);
  await adminQuery(
    `insert into public.client_note_drafts (studio_id, client_id, practitioner_id, kind, target, fields, generation)
     select $1, c, $2, 'consultation', 'new', '{"body":"x"}'::jsonb, gen_random_uuid() from unnest($3::uuid[]) c`,
    [a.studioId, a.practitionerId, ids],
  );
  return ids;
}
async function reset(ids: string[]) {
  await adminQuery(`delete from public.client_note_drafts where studio_id = $1`, [a.studioId]);
  if (ids.length) await adminQuery(`delete from public.clients where id = any($1::uuid[])`, [ids]);
}

describe("0403: the 200-live-draft cap and a retry of a draft that already exists", () => {
  it("the 200th draft's first autosave commits, its response is lost, and the retry (expected revision 0, same writer, same fields) is ACKNOWLEDGED", async () => {
    const ids = await fillTo(199);
    try {
      const [writer, generation] = [randomUUID(), randomUUID()];
      const first = await save({ body: "the 200th draft" }, 0, writer, generation);
      expect(first.status).toBe("ok");
      expect(await liveCount()).toBe(200);
      // The response never arrived: the saver retries exactly the same write.
      const retry = await save({ body: "the 200th draft" }, 0, writer, generation);
      expect(retry.status).toBe("ok");
      expect(retry.revision).toBe(first.revision);
      expect(retry.generation).toBe(generation);
      expect(await liveCount()).toBe(200);
      // And the saver can go on: the next edit at the acknowledged revision is accepted.
      const next = await save({ body: "the 200th draft, edited" }, first.revision, writer, generation);
      expect(next.status).toBe("ok");
      expect(next.fields).toEqual({ body: "the 200th draft, edited" });
    } finally {
      await reset(ids);
    }
  });

  it("a retry by ANOTHER writer at the cap is not acknowledged and does not raise: it is a plain conflict", async () => {
    const ids = await fillTo(199);
    try {
      const generation = randomUUID();
      await save({ body: "mine" }, 0, randomUUID(), generation);
      const other = await save({ body: "someone else's tab" }, 0, randomUUID(), generation);
      expect(other.status).toBe("conflict");
      expect(await liveCount()).toBe(200);
    } finally {
      await reset(ids);
    }
  });

  it("a genuinely NEW draft key at exactly 200 is still refused, and creates nothing", async () => {
    const ids = await fillTo(200);
    try {
      await expect(save({ body: "the 201st" }, 0, randomUUID(), randomUUID())).rejects.toThrow();
      expect(await liveCount()).toBe(200);
      const none = await adminQuery(`select 1 from public.client_note_drafts where client_id = $1 and practitioner_id = $2`, [a.clientId, a.practitionerId]);
      expect(none.rows).toHaveLength(0);
    } finally {
      await reset(ids);
    }
  });

  it("reviving a tombstone of another lifecycle at the cap is still refused (the save command counts a revival itself)", async () => {
    const ids = await fillTo(199);
    try {
      const g1 = randomUUID();
      await save({ body: "will end" }, 0, randomUUID(), g1);
      await adminQuery(
        `update public.client_note_drafts set fields = null, cleared_at = now(), writer = null, generation = null, ended_generation = $3, ended_generations = array[$3::uuid]
          where practitioner_id = $1 and client_id = $2 and kind = 'consultation' and target = 'new'`,
        [a.practitionerId, a.clientId, g1],
      );
      await adminQuery(
        `insert into public.client_note_drafts (studio_id, client_id, practitioner_id, kind, target, fields, generation)
         values ($1, $2, $3, 'budget', 'current', '{"budget_notes":"x"}'::jsonb, gen_random_uuid())`,
        [a.studioId, a.clientId, a.practitionerId],
      ); // 199 + this one = 200 live
      expect(await liveCount()).toBe(200);
      await expect(save({ body: "revive at the cap" }, 0, randomUUID(), randomUUID())).rejects.toThrow();
    } finally {
      await reset(ids);
    }
  });

  it("the cap function keeps its pinned search_path and no privilege for public, anon, authenticated or service_role", async () => {
    const r = (await adminQuery(
      `select p.prosecdef, p.proconfig, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'client_note_drafts_cap'`,
    )).rows[0];
    expect(r.prosecdef).toBe(false);
    expect(r.proconfig).toEqual(["search_path=pg_catalog, pg_temp"]);
    for (const role of ["anon", "authenticated", "service_role"]) {
      const has = (await adminQuery(`select has_function_privilege($1, 'public.client_note_drafts_cap()', 'execute') ok`, [role])).rows[0].ok;
      expect(has, role).toBe(false);
    }
    // PUBLIC (grantee 0) holds no entry in the stored ACL either: has_function_privilege on a named role would still read true through PUBLIC.
    const publicEntries = (await adminQuery(
      `select count(*)::int n from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x where p.oid = 'public.client_note_drafts_cap()'::regprocedure and x.grantee = 0`,
    )).rows[0].n;
    expect(publicEntries).toBe(0);
  });
});
