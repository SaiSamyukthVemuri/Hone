import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  adminQuery, asUser, closePool, purgeAppointmentAudit, resolveLocalDbUrl, seedLegacyClientArchive, seedMember, seedStudio,
  type SeededStudio,
} from "./helpers/harness";

// 0532: two independent connections, with the second write's lock wait
// observed before the first commits. This is the race beneath the two app
// requests (archive check, then archive; booking in between).
const fixtures: SeededStudio[] = [];
async function seed(label: string) {
  const studio = await seedStudio(label, { frontDesk: false });
  fixtures.push(studio);
  return studio;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await purgeAppointmentAudit(fixture.studioId);
    await adminQuery("delete from public.studios where id = $1", [fixture.studioId]);
    await adminQuery("delete from auth.users where id = $1", [fixture.userId]);
  }
});

afterAll(closePool);

const archiveSql = `update public.clients set archived_at = now(), archived_by = $3
  where id = $1 and studio_id = $2 and archived_at is null returning id`;
const archiveParams = (s: SeededStudio) => [s.clientId, s.studioId, s.practitionerId];
const bookSql = `insert into public.appointments
  (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
  values ($1, $2, $3, $4, now() + interval '1 day', now() + interval '1 day 30 minutes', 30, 'confirmed', $5)
  returning id`;
const bookParams = (s: SeededStudio) => [
  randomUUID(), s.studioId, s.clientId, s.practitionerId,
  (randomUUID() + randomUUID()).replaceAll("-", ""),
];

async function lockObserved(waiter: number, holder: number) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const r = await adminQuery("select $2::integer = any(pg_blocking_pids($1)) as blocked", [waiter, holder]);
    if (r.rows[0].blocked) return true;
    await delay(30);
  }
  return false;
}

async function clientState(s: SeededStudio) {
  const { rows } = await adminQuery(`select c.archived_at is not null as archived,
    (select count(*)::int from public.appointments a
      where a.studio_id = c.studio_id and a.client_id = c.id and a.status = 'confirmed' and a.starts_at > now()) as upcoming
    from public.clients c where c.id = $1 and c.studio_id = $2`, [s.clientId, s.studioId]);
  return rows[0];
}

describe("0532 client archive and upcoming visits", () => {
  it.each(["booking", "archive"] as const)("serializes concurrent writes when %s takes the client row first", async (first) => {
    const studio = await seed(`archive-race-${first}`);
    const archive = new Client({ connectionString: resolveLocalDbUrl() });
    const booking = new Client({ connectionString: resolveLocalDbUrl() });
    try {
      await Promise.all([archive.connect(), booking.connect()]);
      await archive.query("begin isolation level read committed");
      await booking.query("begin isolation level read committed");
      await archive.query("set local lock_timeout = '10s'");
      await booking.query("set local lock_timeout = '10s'");
      const archivePid = (await archive.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid;
      const bookingPid = (await booking.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid;
      await archive.query("set local role authenticated");
      await archive.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: studio.userId, role: "authenticated" })]);
      const bookingFirst = first === "booking";
      const doArchive = () => archive.query(archiveSql, archiveParams(studio));
      const doBook = () => booking.query(bookSql, bookParams(studio));

      expect((await (bookingFirst ? doBook() : doArchive())).rowCount).toBe(1);
      const second = (bookingFirst ? doArchive() : doBook()).then(
        (r) => ({ code: "ok", rows: r.rowCount }),
        (error: { code?: string }) => ({ code: error.code, rows: 0 }),
      );
      const waited = await lockObserved(bookingFirst ? archivePid : bookingPid, bookingFirst ? bookingPid : archivePid);
      await (bookingFirst ? booking : archive).query("commit");
      const outcome = await second;
      await (bookingFirst ? archive : booking).query(outcome.code === "ok" ? "commit" : "rollback");

      expect(waited).toBe(true);
      if (bookingFirst) {
        // The archive waited for the booking, then its fresh snapshot saw the visit.
        expect(outcome).toEqual({ code: "P7A01", rows: 0 });
        expect(await clientState(studio)).toEqual({ archived: false, upcoming: 1 });
      } else {
        // Archive first: the booking waits for the archive, then proceeds as before 0532.
        expect(outcome).toEqual({ code: "ok", rows: 1 });
        expect(await clientState(studio)).toEqual({ archived: true, upcoming: 1 });
      }
    } finally {
      await Promise.allSettled([archive.end(), booking.end()]);
    }
  }, 20_000);

  it("refuses for any studio member, stays studio-scoped, and allows archive once the visit is cancelled", async () => {
    const studio = await seed("archive-rls-owner");
    const outsider = await seed("archive-rls-outsider");
    const member = await seedMember(studio, "archive-rls-member");
    try {
      const visitId = (await adminQuery(bookSql, bookParams(studio))).rows[0].id;
      expect((await asUser(outsider.userId, (q) => q(archiveSql, archiveParams(studio)))).rowCount).toBe(0);
      await expect(asUser(member.userId, (q) => q(archiveSql, [studio.clientId, studio.studioId, member.practitionerId])))
        .rejects.toMatchObject({ code: "P7A01" });
      await expect(asUser(studio.userId, (q) => q(archiveSql, archiveParams(studio))))
        .rejects.toMatchObject({ code: "P7A01" });
      await adminQuery("update public.appointments set status = 'cancelled' where id = $1", [visitId]);
      expect((await asUser(studio.userId, (q) => q(archiveSql, archiveParams(studio)))).rowCount).toBe(1);
      expect((await asUser(studio.userId, (q) => q(`update public.clients set archived_at = null, archived_by = null
        where id = $1 and studio_id = $2 returning id`, [studio.clientId, studio.studioId]))).rowCount).toBe(1);
    } finally {
      await adminQuery("delete from public.practitioners where id = $1", [member.practitionerId]);
      await adminQuery("delete from auth.users where id = $1", [member.userId]);
    }
  });

  it("ignores past, cancelled, completed and no-show visits", async () => {
    const studio = await seed("archive-non-blocking");
    for (const [status, offset] of [["confirmed", "-2 days"], ["cancelled", "1 day"], ["completed", "-1 day"], ["no_show", "-3 days"]] as const) {
      await adminQuery(`insert into public.appointments
        (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
        values ($1, $2, $3, $4, now() + $6::interval, now() + $6::interval + interval '30 minutes', 30, $5, $7)`,
      [randomUUID(), studio.studioId, studio.clientId, studio.practitionerId, status, offset, (randomUUID() + randomUUID()).replaceAll("-", "")]);
    }
    expect((await asUser(studio.userId, (q) => q(archiveSql, archiveParams(studio)))).rowCount).toBe(1);
  });

  it("leaves an already archived client's upcoming visits bookable and movable, as before", async () => {
    const studio = await seed("archive-legacy");
    const visitId = (await adminQuery(bookSql, bookParams(studio))).rows[0].id;
    await seedLegacyClientArchive(studio.studioId, studio.clientId);
    await adminQuery("update public.appointments set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = $1", [visitId]);
    expect((await adminQuery(bookSql.replace("interval '1 day'", "interval '2 days'").replace("interval '1 day 30 minutes'", "interval '2 days 30 minutes'"), bookParams(studio))).rowCount).toBe(1);
    expect(await clientState(studio)).toEqual({ archived: true, upcoming: 2 });
  });

  it("does not give application roles execute permission on either trigger function", async () => {
    const r = await adminQuery(`select has_function_privilege(role, fn, 'execute') as callable
      from unnest(array['anon', 'authenticated', 'service_role']) role
      cross join unnest(array['public.guard_client_archive_upcoming_visits()', 'public.lock_client_for_upcoming_visit()']) fn`);
    expect(r.rows).toEqual(Array.from({ length: 6 }, () => ({ callable: false })));
  });
});
