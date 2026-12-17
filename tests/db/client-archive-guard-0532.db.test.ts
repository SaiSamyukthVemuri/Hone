import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  adminQuery, asUser, closePool, purgeAppointmentAudit, resolveLocalDbUrl, seedHistoricalAppointmentAudit,
  seedLegacyClientArchive, seedMember, seedStudio, type SeededStudio,
} from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

// 0532: an archived client never gains an upcoming confirmed visit, and a
// client with one cannot be archived. Two independent connections test the
// race beneath the app requests, with the second write's lock wait observed
// before the first commits.
const fixtures: SeededStudio[] = [];
async function seed(label: string) {
  const studio = await seedStudio(label);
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

const hash64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");
const archiveSql = `update public.clients set archived_at = now(), archived_by = $3
  where id = $1 and studio_id = $2 and archived_at is null returning id`;
const archiveParams = (s: SeededStudio) => [s.clientId, s.studioId, s.practitionerId];
const bookSql = (offset = "1 day") => `insert into public.appointments
  (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
  values ($1, $2, $3, $4, now() + interval '${offset}', now() + interval '${offset}' + interval '30 minutes', 30, 'confirmed', $5)
  returning id`;
const bookParams = (s: SeededStudio) => [randomUUID(), s.studioId, s.clientId, s.practitionerId, hash64()];
type Outcome = { code: string | undefined; message?: string };
const refusal = (p: Promise<unknown>): Promise<Outcome> =>
  p.then(() => ({ code: "ok" }), (e: { code?: string; message?: string }) => ({ code: e.code, message: e.message }));

async function lockObserved(waiter: number, holder: number) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const r = await adminQuery("select $2::integer = any(pg_blocking_pids($1)) as blocked", [waiter, holder]);
    if (r.rows[0].blocked) return true;
    await delay(30);
  }
  return false;
}

async function clientState(s: { studioId: string; clientId: string }) {
  const { rows } = await adminQuery(`select c.archived_at is not null as archived,
    (select count(*)::int from public.appointments a
      where a.studio_id = c.studio_id and a.client_id = c.id and a.status = 'confirmed' and a.starts_at > now()) as upcoming
    from public.clients c where c.id = $1 and c.studio_id = $2`, [s.clientId, s.studioId]);
  return rows[0];
}

describe("0532 race between archive and booking", () => {
  it.each(["booking", "archive"] as const)("serializes when %s takes the client row first; exactly one write wins", async (first) => {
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
      const doBook = () => booking.query(bookSql(), bookParams(studio));

      expect((await (bookingFirst ? doBook() : doArchive())).rowCount).toBe(1);
      const second = refusal(bookingFirst ? doArchive() : doBook());
      const waited = await lockObserved(bookingFirst ? archivePid : bookingPid, bookingFirst ? bookingPid : archivePid);
      await (bookingFirst ? booking : archive).query("commit");
      const outcome = await second;
      await (bookingFirst ? archive : booking).query("rollback");

      expect(waited).toBe(true);
      expect(outcome.code).toBe(bookingFirst ? "P7A01" : "P7A02");
      expect(await clientState(studio)).toEqual(bookingFirst ? { archived: false, upcoming: 1 } : { archived: true, upcoming: 0 });
    } finally {
      await Promise.allSettled([archive.end(), booking.end()]);
    }
  }, 20_000);
});

describe("0532 archive side", () => {
  it("refuses for any studio member, stays studio-scoped, and archives once the visit is cancelled", async () => {
    const studio = await seed("archive-rls-owner");
    const outsider = await seed("archive-rls-outsider");
    const member = await seedMember(studio, "archive-rls-member");
    try {
      const visitId = (await adminQuery(bookSql(), bookParams(studio))).rows[0].id;
      expect((await asUser(outsider.userId, (q) => q(archiveSql, archiveParams(studio)))).rowCount).toBe(0);
      await expect(asUser(member.userId, (q) => q(archiveSql, [studio.clientId, studio.studioId, member.practitionerId])))
        .rejects.toMatchObject({ code: "P7A01" });
      await adminQuery("update public.appointments set status = 'cancelled', cancelled_at = now() where id = $1", [visitId]);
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
      [randomUUID(), studio.studioId, studio.clientId, studio.practitionerId, status, offset, hash64()]);
    }
    expect((await asUser(studio.userId, (q) => q(archiveSql, archiveParams(studio)))).rowCount).toBe(1);
  });
});

describe("0532 booking side: an archived client needs reactivation first", () => {
  it("refuses a new upcoming visit, allows past records, and books again after reactivation", async () => {
    const studio = await seed("book-archived");
    await asUser(studio.userId, (q) => q(archiveSql, archiveParams(studio)));
    expect(await refusal(adminQuery(bookSql(), bookParams(studio)))).toMatchObject({ code: "P7A02" });
    expect((await adminQuery(bookSql("-1 day"), bookParams(studio))).rowCount).toBe(1);
    await adminQuery("update public.clients set archived_at = null, archived_by = null where id = $1", [studio.clientId]);
    expect((await adminQuery(bookSql(), bookParams(studio))).rowCount).toBe(1);
  });

  it("keeps a legacy upcoming visit: it can be cancelled or edited, but not moved or reconfirmed until reactivation", async () => {
    const studio = await seed("archive-legacy");
    const visitId = (await adminQuery(bookSql(), bookParams(studio))).rows[0].id;
    const other = (await adminQuery(bookSql("3 days"), bookParams(studio))).rows[0].id;
    await seedLegacyClientArchive(studio.studioId, studio.clientId);
    expect(await clientState(studio)).toEqual({ archived: true, upcoming: 2 });
    const move = `update public.appointments set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = $1 returning id`;
    expect(await refusal(adminQuery(move, [visitId]))).toMatchObject({ code: "P7A02" });
    await adminQuery("update public.appointments set status = 'cancelled', cancelled_at = now() where id = $1", [other]);
    expect(await refusal(adminQuery("update public.appointments set status = 'confirmed', cancelled_at = null where id = $1", [other]))).toMatchObject({ code: "P7A02" });
    await adminQuery("update public.appointments set notes = 'still kept' where id = $1", [visitId]);
    await adminQuery("update public.clients set archived_at = null, archived_by = null where id = $1", [studio.clientId]);
    expect((await adminQuery(move, [visitId])).rowCount).toBe(1);
  });
});

describe("0532 booking paths", () => {
  let B: SynthStudio | undefined;
  let serviceId: string;
  const studio = () => B as SynthStudio;
  const owner = () => studio().practitioners[0].practitionerId;
  const P = (i: number) => studio().practitioners[i].practitionerId;
  const REASON = "Cancelled by mistake, client still coming";

  async function setup() {
    B = await seedSynthStudioB();
    await adminQuery(`update public.studios set timezone = 'UTC', buffer_minutes = 0 where id = $1`, [B.studioId]);
    serviceId = (await adminQuery(`insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
      values ($1,$2,'Consult',30,0,true) returning id`, [randomUUID(), B.studioId])).rows[0].id;
    await seedStudioWideOpenAllWeek(B.studioId, "09:00", "17:00");
  }
  const nextWeekday = (hh: number) => {
    const d = new Date(Date.now() + 7 * 86_400_000);
    while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(hh, 0, 0, 0);
    return d.toISOString();
  };
  const staffBook = (start: string) => adminQuery(
    `select result, appointment_id from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,true)`,
    [studio().studioId, owner(), owner(), studio().clientId, serviceId, start, hash64()],
  );
  const archiveB = () => adminQuery("update public.clients set archived_at = now() where id = $1 and studio_id = $2", [studio().clientId, studio().studioId]);
  const cancelledFuture = async (practitionerId: string) => {
    const id = randomUUID();
    await adminQuery(`insert into public.appointments(id,studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,status,cancelled_at)
      values ($1,$2,$3,$4,now() + interval '5 days',now() + interval '5 days 1 hour',60,'cancelled',now())`,
    [id, studio().studioId, studio().clientId, practitionerId]);
    await seedHistoricalAppointmentAudit({ appointmentId: id, actorType: "practitioner", actorId: owner(), action: "cancelled", createdAtSql: "now() - interval '1 hour'" });
    return id;
  };
  const revert = (id: string, replacement?: string) => (replacement === undefined
    ? adminQuery(`select public.revert_appointment_outcome($1,$2,$3,'cancelled',$4) r`, [id, studio().studioId, studio().userId, REASON])
    : adminQuery(`select public.revert_appointment_outcome($1,$2,$3,'cancelled',$4,$5) r`, [id, studio().studioId, studio().userId, REASON, replacement])
  ).then((r) => {
    if (r.rows[0].r !== "ok") throw Object.assign(new Error(`refused: ${r.rows[0].r}`), { code: r.rows[0].r as string });
    return r;
  });

  afterEach(async () => {
    if (B) await dropSynthStudio(B);
    B = undefined;
  });

  it("staff booking refuses an archived client and books again after reactivation", async () => {
    await setup();
    await archiveB();
    expect(await refusal(staffBook(nextWeekday(10)))).toMatchObject({ code: "P7A02" });
    await adminQuery("update public.clients set archived_at = null where id = $1", [studio().clientId]);
    expect((await staffBook(nextWeekday(10))).rows[0].result).toBe("created");
  });

  it("staff move refuses a legacy visit of an archived client; reassigning it to another practitioner at the same time is allowed", async () => {
    await setup();
    const booked = (await staffBook(nextWeekday(10))).rows[0];
    expect(booked.result).toBe("created");
    await seedLegacyClientArchive(studio().studioId, studio().clientId);
    const t = (await adminQuery("select starts_at, ends_at from public.appointments where id = $1", [booked.appointment_id])).rows[0];
    const move = (target: string | null, start: string) => adminQuery(
      `select * from public.move_or_reassign_appointment($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,true)`,
      [booked.appointment_id, studio().studioId, owner(), target, t.starts_at, t.ends_at, start],
    );
    expect(await refusal(move(null, nextWeekday(13)))).toMatchObject({ code: "P7A02" });
    // A reassign neither creates nor moves the visit (practitioner removal relies on it).
    expect((await move(P(1), new Date(t.starts_at).toISOString())).rows[0].result).toBe("reassigned");
  });

  it("restoring a cancelled future visit refuses an archived client and changes nothing", async () => {
    await setup();
    const id = await cancelledFuture(owner());
    await archiveB();
    expect(await refusal(revert(id))).toMatchObject({ code: "P7A02" });
    expect((await adminQuery("select status from public.appointments where id = $1", [id])).rows[0].status).toBe("cancelled");
  });

  it("restore hitting both rules: the practitioner rule answers first when present, then the archive rule", async () => {
    await setup();
    const id = await cancelledFuture(P(1));
    await adminQuery("update public.practitioners set active = false where id = $1", [P(1)]);
    await archiveB();
    const sixArg = (await adminQuery(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'revert_appointment_outcome' and p.pronargs = 6`)).rows[0].n === 1;
    const first = await refusal(revert(id));
    if (sixArg) {
      // The practitioner-removal rule (0527) refuses first, as a result code, before any write.
      expect(first.code).toBe("practitioner_inactive");
      expect(await refusal(revert(id, owner()))).toMatchObject({ code: "P7A02" });
    } else {
      expect(first.code).toBe("P7A02");
    }
    expect(first.message).toBeTruthy();
    expect((await adminQuery("select status, practitioner_id from public.appointments where id = $1", [id])).rows[0])
      .toEqual({ status: "cancelled", practitioner_id: P(1) });
  });
});

describe("0532 grants", () => {
  it("does not give application roles execute permission on either trigger function", async () => {
    const r = await adminQuery(`select has_function_privilege(role, fn, 'execute') as callable
      from unnest(array['anon', 'authenticated', 'service_role']) role
      cross join unnest(array['public.guard_client_archive_upcoming_visits()', 'public.guard_upcoming_visit_client_archive()']) fn`);
    expect(r.rows).toEqual(Array.from({ length: 6 }, () => ({ callable: false })));
  });
});
