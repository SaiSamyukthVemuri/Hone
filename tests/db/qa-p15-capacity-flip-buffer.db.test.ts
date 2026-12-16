import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { adminQuery, closePool } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

let B: SynthStudio;
const P = (i: number) => B.practitioners[i].practitionerId;

async function book(practitionerId: string, startIso: string, endIso: string, override = false) {
  const { rows } = await adminQuery(
    `insert into public.appointments (studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes,
         status, booked_outside_availability)
     values ($1,$2,$3,$4,$5,(extract(epoch from ($5::timestamptz - $4::timestamptz)) / 60)::int,'confirmed',$6)
     returning id`,
    [B.studioId, B.clientId, practitionerId, startIso, endIso, override],
  );
  return rows[0].id as string;
}

const bookedBuffers = () => adminQuery(
  `select id, buffer_minutes_snapshot, blocked_ends_at::text from public.appointments where studio_id=$1 order by id`,
  [B.studioId],
).then((result) => result.rows);

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(`update public.studios set timezone = 'America/Toronto', buffer_minutes = 0 where id = $1`, [B.studioId]);
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
});
afterAll(async () => {
  await closePool();
});

describe("QA-P15 CAL-P15-01: a capacity flip does not re-judge untouched appointments against today's buffer", () => {
  it("turning practitioner capacity ON succeeds after the studio raised its buffer over back-to-back history", async () => {
    await book(P(0), "2026-11-02T14:00:00Z", "2026-11-02T15:00:00Z");
    await book(P(0), "2026-11-02T15:00:00Z", "2026-11-02T16:00:00Z");
    const before = await bookedBuffers();
    await adminQuery(`update public.studios set buffer_minutes = 15 where id = $1`, [B.studioId]);
    await expect(
      adminQuery(`update public.studios set practitioner_capacity_enabled = true where id = $1`, [B.studioId]),
    ).resolves.toBeDefined();
    const res = await adminQuery(
      `select count(*)::int as n from public.studio_calendar_reservations where studio_id = $1 and source_kind = 'appointment' and resource_key = $2`,
      [B.studioId, P(0)],
    );
    expect(res.rows[0].n).toBe(2);
    expect(await bookedBuffers()).toEqual(before);
  });

  it("retiring capacity succeeds when its own overlap precheck passes on the booked buffers", async () => {
    await adminQuery(`update public.studios set practitioner_capacity_enabled = true where id = $1`, [B.studioId]);
    await book(P(1), "2027-02-03T15:00:00Z", "2027-02-03T16:00:00Z");
    await book(P(2), "2027-02-03T16:05:00Z", "2027-02-03T17:00:00Z");
    const before = await bookedBuffers();
    await adminQuery(`update public.studios set buffer_minutes = 15, practitioner_capacity_booking_enabled = false where id = $1`, [B.studioId]);
    await expect(adminQuery(`select public.retire_practitioner_capacity($1)`, [B.studioId])).resolves.toBeDefined();
    expect((await adminQuery("select practitioner_capacity_enabled from public.studios where id=$1", [B.studioId])).rows)
      .toEqual([{ practitioner_capacity_enabled: false }]);
    expect(await bookedBuffers()).toEqual(before);
  });

  it("CONTROL: moving an appointment is still judged against the current buffer", async () => {
    await book(P(0), "2027-02-03T14:00:00Z", "2027-02-03T15:00:00Z");
    await book(P(0), "2027-02-03T16:00:00Z", "2027-02-03T17:00:00Z");
    await adminQuery(`update public.studios set buffer_minutes = 15 where id = $1`, [B.studioId]);
    await expect(
      adminQuery(
        `update public.appointments set starts_at = '2027-02-03T15:05:00Z', ends_at = '2027-02-03T16:00:00Z', duration_minutes = 55
          where studio_id = $1 and starts_at = '2027-02-03T16:00:00Z'`,
        [B.studioId],
      ),
    ).rejects.toMatchObject({ code: "HB001" });
  });

  it("CONTROL: restoring a cancelled appointment is still judged against the current buffer", async () => {
    await book(P(0), "2027-02-03T14:00:00Z", "2027-02-03T15:00:00Z");
    const id = randomUUID();
    await adminQuery(
      `insert into public.appointments (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status)
       values ($1,$2,$3,$4,'2027-02-03T15:05:00Z','2027-02-03T16:00:00Z',55,'cancelled')`,
      [id, B.studioId, B.clientId, P(0)],
    );
    await adminQuery(`update public.studios set buffer_minutes = 15 where id = $1`, [B.studioId]);
    await expect(
      adminQuery(`update public.appointments set status = 'confirmed' where id = $1`, [id]),
    ).rejects.toMatchObject({ code: "HB001" });
  });
});

describe("0493 keeps the trailing gap free before structural reservations", () => {
  function dateIn(days: number) {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  }

  beforeEach(async () => {
    await adminQuery("update public.studios set timezone='UTC',buffer_minutes=15 where id=$1", [B.studioId]);
    await seedStudioWideOpenAllWeek(B.studioId, "06:00", "23:59");
  });

  async function timedBreak(date: string, practitioner: string | null = null) {
    await adminQuery(
      `insert into public.studio_timed_blocks (studio_id, practitioner_id, starts_at, ends_at, category)
       values ($1,$2,$3,$4,'break')`,
      [B.studioId, practitioner, `${date}T15:00:00Z`, `${date}T16:00:00Z`],
    );
  }

  const validate = (practitioner: string, start: string, end: string, override = false) =>
    adminQuery(`select public.validate_appointment_availability($1,$2,null,$3,$4,null,$5) result`,
      [B.studioId, practitioner, start, end, override]).then((r) => r.rows[0].result);

  it("staff validation and direct writes refuse a pre-break overlap in capacity-off mode, even with owner override", async () => {
    const date = dateIn(4);
    await timedBreak(date);
    const start = `${date}T13:55:00Z`, end = `${date}T14:55:00Z`;
    const service = (await adminQuery(
      `insert into public.services (studio_id,name,default_duration_minutes,active,price_cents)
       values ($1,'Synthetic consultation',60,true,0) returning id`, [B.studioId],
    )).rows[0].id;
    for (const override of [false, true]) {
      expect(await validate(P(0), start, end, override)).toBe("buffer_conflict");
      const staff = await adminQuery(
        `select result from public.create_internal_appointment_v2($1,$2,$2,$3,$4,$5,$6,null,null,$7)`,
        [B.studioId, P(0), B.clientId, service, start, createHash("sha256").update(randomUUID()).digest("hex"), override],
      );
      expect(staff.rows[0].result).toBe("buffer_conflict");
      await expect(book(P(0), start, end, override)).rejects.toMatchObject({ code: "HB001" });
    }
    await expect(book(P(0), `${date}T13:45:00Z`, `${date}T14:45:00Z`)).resolves.toBeTruthy();
    await expect(book(P(0), `${date}T15:45:00Z`, `${date}T16:00:00Z`, true)).rejects.toMatchObject({ code: "23P01" });
    await expect(book(P(0), `${date}T16:00:00Z`, `${date}T17:00:00Z`)).resolves.toBeTruthy();
    await expect(book(P(0), `${date}T17:05:00Z`, `${date}T18:00:00Z`)).rejects.toMatchObject({ code: "HB001" });
    await expect(book(P(0), `${date}T17:05:00Z`, `${date}T18:00:00Z`, true)).resolves.toBeTruthy();
  });

  it("a rejected reschedule leaves the original slot and its booked buffer intact, and an exact-edge move succeeds", async () => {
    const date = dateIn(5);
    const originalStart = `${date}T11:00:00Z`, originalEnd = `${date}T12:00:00Z`;
    const id = await book(P(0), originalStart, originalEnd);
    await timedBreak(date);
    const before = await bookedBuffers();
    const move = (start: string) => adminQuery(
      `select result from public.move_or_reassign_appointment($1,$2,$3,null,$4,$5,$6,true)`,
      [id, B.studioId, P(0), originalStart, originalEnd, start],
    ).then((r) => r.rows[0].result);
    expect(await move(`${date}T13:55:00Z`)).toBe("buffer_conflict");
    expect(await bookedBuffers()).toEqual(before);
    expect(await move(`${date}T13:45:00Z`)).toBe("moved");
  });

  it("a practitioner-scoped break protects only that practitioner's buffer when capacity is on", async () => {
    const date = dateIn(6);
    await adminQuery(
      `update public.studios set practitioner_capacity_enabled=true,practitioner_capacity_booking_enabled=true where id=$1`,
      [B.studioId],
    );
    await timedBreak(date, P(1));
    const start = `${date}T13:55:00Z`, end = `${date}T14:55:00Z`;
    expect(await validate(P(1), start, end)).toBe("buffer_conflict");
    expect(await validate(P(2), start, end)).toBe("ok");
    await expect(book(P(1), start, end, true)).rejects.toMatchObject({ code: "HB001" });
    await expect(book(P(2), start, end)).resolves.toBeTruthy();
  });

  it("a full-day blockout protects its midnight boundary without padding the earlier appointment's treatment interval", async () => {
    const before = dateIn(7), closed = dateIn(8);
    await adminQuery("insert into public.studio_blockouts (studio_id,starts_on,ends_on) values ($1,$2,$2)", [B.studioId, closed]);
    expect(await validate(P(0), `${before}T22:55:00Z`, `${before}T23:55:00Z`)).toBe("buffer_conflict");
    await expect(book(P(0), `${before}T22:55:00Z`, `${before}T23:55:00Z`, true)).rejects.toMatchObject({ code: "HB001" });
    await expect(book(P(0), `${before}T22:45:00Z`, `${before}T23:45:00Z`)).resolves.toBeTruthy();
  });
});
