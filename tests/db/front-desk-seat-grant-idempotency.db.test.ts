import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// 0405: a seat grant is idempotent on an EXACT operation key, decided inside the database command under the studio's seat lock. The admin page makes
// one key per rendered form, so a double click, a retry or a replayed post carries the same key and is one grant; a different form (a different intended
// grant) carries a different key and is its own grant. There is no time window: nothing about "how recently" decides anything. Synthetic values only.

const ACTOR = ["00000000-0000-4000-8000-0000000000aa", "fixture-admin@harness.local"] as const;
let S: SeededStudio;

const grantWith = (key: string | null, seats: number, o: { source?: string; reason?: string; expires?: string | null } = {}) =>
  adminQuery(`select public.admin_grant_front_desk_seats($1,$2,$3,$4,$5,$6,$7,$8) as id`, [
    S.studioId, seats, o.source ?? "pilot", o.reason ?? "fixture grant", o.expires ?? null, ACTOR[0], ACTOR[1], key,
  ]).then((r) => r.rows[0].id as string);
const rows = () => adminQuery(`select id, seats from public.studio_front_desk_seats where studio_id = $1 order by seats, id`, [S.studioId]).then((r) => r.rows as { id: string; seats: number }[]);
const events = () =>
  adminQuery(`select count(*)::int as n from public.admin_action_events where studio_id = $1 and action = 'front_desk_seats_granted'`, [S.studioId]).then((r) => r.rows[0].n as number);
const clear = async () => {
  await adminQuery(`delete from public.studio_front_desk_seats where studio_id = $1`, [S.studioId]);
  await adminQuery(`delete from public.admin_action_events where studio_id = $1 and action like 'front_desk_seats_%'`, [S.studioId]);
};

beforeAll(async () => {
  S = await seedStudio("fd-grant-key", { frontDesk: false });
});
afterAll(async () => {
  if (S) {
    await clear();
    await adminQuery(`delete from public.practitioners where studio_id = $1`, [S.studioId]);
    await adminQuery(`delete from public.clients where studio_id = $1`, [S.studioId]);
    await adminQuery(`delete from public.studios where id = $1`, [S.studioId]);
  }
  await closePool();
});

describe("one operation key is one grant, even when the calls overlap", () => {
  it("six simultaneous identical calls with the SAME key make exactly one grant, one audit event, and return one id", async () => {
    for (let round = 0; round < 3; round++) {
      await clear();
      const key = randomUUID();
      const ids = await Promise.all(Array.from({ length: 6 }, () => grantWith(key, 3)));
      expect(new Set(ids).size).toBe(1);
      expect(await rows()).toEqual([{ id: ids[0], seats: 3 }]);
      expect(await events()).toBe(1);
    }
  });

  it("CONTROL: simultaneous calls with two DIFFERENT seat counts and different keys make two grants (nothing is merged)", async () => {
    await clear();
    const [a, b] = await Promise.all([grantWith(randomUUID(), 2), grantWith(randomUUID(), 4)]);
    expect(a).not.toBe(b);
    expect((await rows()).map((r) => r.seats)).toEqual([2, 4]);
    expect(await events()).toBe(2);
  });

  it("CONTROL: two identical grants with DIFFERENT keys are two grants (two intended grants are never collapsed)", async () => {
    await clear();
    const [a, b] = await Promise.all([grantWith(randomUUID(), 3), grantWith(randomUUID(), 3)]);
    expect(a).not.toBe(b);
    expect(await rows()).toHaveLength(2);
  });

  it("a replay long after the first call still returns the same grant and writes nothing, including after the grant was revoked", async () => {
    await clear();
    const key = randomUUID();
    const first = await grantWith(key, 5);
    await adminQuery(`select public.admin_revoke_front_desk_seats($1,'fixture revoke',$2,$3)`, [first, ACTOR[0], ACTOR[1]]);
    expect(await grantWith(key, 5)).toBe(first);
    expect(await rows()).toHaveLength(1);
    expect(await events()).toBe(1);
  });

  it("the same key with a DIFFERENT grant is refused (23505), changing nothing; each of the six fields counts", async () => {
    await clear();
    const key = randomUUID();
    const future = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const first = await grantWith(key, 3, { expires: future });
    const variants: Parameters<typeof grantWith>[2][] = [
      { expires: future, source: "custom_agreed" },
      { expires: future, reason: "another reason" },
      { expires: null },
      { expires: new Date(Date.now() + 6 * 86_400_000).toISOString() },
    ];
    for (const v of variants) await expect(grantWith(key, 3, v)).rejects.toMatchObject({ code: "23505" });
    await expect(grantWith(key, 4, { expires: future })).rejects.toMatchObject({ code: "23505" });
    await expect(
      adminQuery(`select public.admin_grant_front_desk_seats($1,3,'pilot','fixture grant',$2,$3,'someone-else@harness.local',$4)`, [S.studioId, future, ACTOR[0], key]),
    ).rejects.toMatchObject({ code: "23505" });
    expect(await rows()).toEqual([{ id: first, seats: 3 }]);
    expect(await events()).toBe(1);
  });

  it("no key still works and is not idempotent: two key-less calls are two grants", async () => {
    await clear();
    await grantWith(null, 1);
    await grantWith(null, 1);
    expect(await rows()).toHaveLength(2);
  });

  it("the key is part of the grant and is never edited afterwards", async () => {
    await clear();
    const id = await grantWith(randomUUID(), 2);
    await expect(adminQuery(`update public.studio_front_desk_seats set operation_key = $2 where id = $1`, [id, randomUUID()])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("who can call it", () => {
  it("only service_role can execute the grant command, the old seven-argument form is gone, and no other role can", async () => {
    const r = await adminQuery(
      `select r.rolname, has_function_privilege(r.rolname, 'public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)', 'execute') as ok
         from pg_roles r where r.rolname in ('anon','authenticated','service_role') order by 1`,
    );
    expect(Object.fromEntries(r.rows.map((x) => [x.rolname, x.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
    const old = await adminQuery(`select to_regprocedure('public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text)') as f`);
    expect(old.rows[0].f).toBeNull();
    const n = await adminQuery(`select count(*)::int as n from pg_proc where proname = 'admin_grant_front_desk_seats' and pronamespace = 'public'::regnamespace`);
    expect(n.rows[0].n).toBe(1);
  });
});
