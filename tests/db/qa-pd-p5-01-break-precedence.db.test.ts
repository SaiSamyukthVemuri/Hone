import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioA, type SynthStudio } from "./helpers/synth-fleet";

// PD-P5-01 (product decision, Sam, 2026-12-13):
// 1. A one-off timed block must preserve the unavailable time of an overlapping
//    recurring break unless the practitioner explicitly replaces that break.
// 2. Full-day closures supersede recurring breaks. Removing closures restores
//    applicable breaks.
// 3. Never silently reopen unavailable appointment slots.
// These tests pin that behaviour so a later change cannot quietly reopen
// break time through a timed block or a removed closure.

let S: SynthStudio;
const TZ = "America/Toronto";

async function q1(sql: string, params: unknown[] = []) {
  return (await adminQuery(sql, params)).rows[0];
}
const todayLocal = async () => (await q1(`select ((now() at time zone $1)::date)::text d`, [TZ])).d as string;
const plusDays = async (d: string, n: number) => (await q1(`select (($1::date)+$2::int)::text d`, [d, n])).d as string;
const tuesdayOnOrAfter = async (d: string) =>
  (await q1(`select (($1::date)+((2-extract(dow from $1::date)::int+7)%7))::text d`, [d])).d as string;
const localAt = async (d: string, hhmm: string) =>
  ((await q1(`select (($1::date + $2::time) at time zone $3) t`, [d, hhmm, TZ])).t as Date).toISOString();

async function offered(day: string, durationMinutes = 60): Promise<string[]> {
  const r = await adminQuery(
    `select to_char(c at time zone $3,'HH24:MI') t from public.public_booking_slot_candidates($1,$2::date,$4) c order by c`,
    [S.studioId, day, TZ, durationMinutes],
  );
  return r.rows.map((x) => x.t as string);
}
async function hasOccurrence(ruleId: string, day: string): Promise<boolean> {
  const r = await q1(
    `select count(*)::int n from public.studio_recurring_break_occurrences o
       join public.studio_calendar_reservations r on r.source_kind='recurring_break_occurrence' and r.source_id=o.id
      where o.rule_id=$1 and o.occurrence_date=$2::date`,
    [ruleId, day],
  );
  return r.n === 1;
}
async function timedBlock(day: string, from: string, to: string) {
  return adminQuery(
    `insert into public.studio_timed_blocks (id, studio_id, starts_at, ends_at, category, practitioner_id)
     values ($1,$2,$3::timestamptz,$4::timestamptz,'meeting',null) returning id`,
    [randomUUID(), S.studioId, await localAt(day, from), await localAt(day, to)],
  )
    .then((r) => ({ ok: true as const, id: r.rows[0].id as string, code: null as string | null }))
    .catch((e) => ({ ok: false as const, id: null as string | null, code: (e as { code?: string }).code ?? null }));
}
async function lunchRule(): Promise<string> {
  const horizon = await plusDays(await todayLocal(), 386);
  return (
    await q1(
      `select public.create_recurring_break_rule_and_materialize($1,'Lunch',array[1,2,3,4,5],'12:00','13:00',true,$2,$3::date,null) id`,
      [S.studioId, S.practitionerId, horizon],
    )
  ).id as string;
}

beforeEach(async () => {
  S = await seedSynthStudioA();
  await adminQuery(`update public.studios set timezone=$2, buffer_minutes=0 where id=$1`, [S.studioId, TZ]);
  await seedStudioWideOpenAllWeek(S.studioId, "09:00", "17:00");
  await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Treatment',60,0,true)`,
    [randomUUID(), S.studioId],
  );
});
afterEach(async () => {
  if (S) await dropSynthStudio(S);
});
afterAll(async () => {
  await closePool();
});

describe("PD-P5-01: break time is never silently reopened", () => {
  it("a one-off timed block over a recurring break leaves the break's time unavailable", async () => {
    const ruleId = await lunchRule();
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 21));
    expect(await hasOccurrence(ruleId, day)).toBe(true);

    // Exact overlap and partial overlap, both ends.
    for (const [from, to] of [["12:00", "13:00"], ["11:30", "12:30"], ["12:30", "13:30"]] as const) {
      await timedBlock(day, from, to); // accepted or refused, the break must survive
      expect(await hasOccurrence(ruleId, day)).toBe(true);
      const slots = await offered(day);
      expect(slots).not.toContain("12:00");
      expect(slots).not.toContain("11:30");
      expect(slots).not.toContain("12:30");
    }
  });

  it("removing a timed block that touched the break does not remove the break", async () => {
    const ruleId = await lunchRule();
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 21));
    const tb = await timedBlock(day, "13:00", "14:00"); // adjacent: must be allowed
    expect({ ok: tb.ok, code: tb.code }).toEqual({ ok: true, code: null });
    await adminQuery(`delete from public.studio_timed_blocks where id=$1`, [tb.id]);
    expect(await hasOccurrence(ruleId, day)).toBe(true);
    expect(await offered(day)).not.toContain("12:00");
    expect(await offered(day)).toContain("13:00");
  });

  it("a full-day closure supersedes the break, and removing it restores the break without reopening noon", async () => {
    const ruleId = await lunchRule();
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 21));
    const closure = await q1(
      `insert into public.studio_blockouts (id, studio_id, starts_on, ends_on, reason) values ($1,$2,$3,$3,'Closed') returning id`,
      [randomUUID(), S.studioId, day],
    );
    expect(await hasOccurrence(ruleId, day)).toBe(false);
    expect(await offered(day)).toEqual([]);
    await adminQuery(`delete from public.studio_blockouts where id=$1`, [closure.id]);
    expect(await hasOccurrence(ruleId, day)).toBe(true);
    const slots = await offered(day);
    expect(slots).not.toContain("12:00");
    expect(slots).toContain("09:00");
    expect(slots).toContain("13:00");
  });

  it("a multi-day closure restores every covered weekday's break when removed", async () => {
    const ruleId = await lunchRule();
    const mon = await plusDays(await tuesdayOnOrAfter(await plusDays(await todayLocal(), 21)), 6);
    const fri = await plusDays(mon, 4);
    const closure = await q1(
      `insert into public.studio_blockouts (id, studio_id, starts_on, ends_on, reason) values ($1,$2,$3,$4,'Holiday') returning id`,
      [randomUUID(), S.studioId, mon, fri],
    );
    await adminQuery(`delete from public.studio_blockouts where id=$1`, [closure.id]);
    for (let i = 0; i < 5; i++) {
      const d = await plusDays(mon, i);
      expect(await hasOccurrence(ruleId, d)).toBe(true);
      expect(await offered(d)).not.toContain("12:00");
    }
  });

  it("keeps the entire break unavailable when the horizon reaches a partial timed block", async () => {
    const ruleId = await lunchRule();
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 392));
    const block = await timedBlock(day, "12:15", "12:45");
    expect(block.ok).toBe(true);

    await adminQuery(`select public.extend_recurring_break_rule($1,$2::date)`, [ruleId, await plusDays(day, 1)]);
    expect(await hasOccurrence(ruleId, day)).toBe(true);
    const closure = adminQuery(
      `insert into public.studio_blockouts (id, studio_id, starts_on, ends_on, reason) values ($1,$2,$3,$3,'Closed')`,
      [randomUUID(), S.studioId, day],
    );
    await expect(closure).rejects.toMatchObject({ code: "23P01" });
    expect(await hasOccurrence(ruleId, day)).toBe(true);
    const withBlock = await offered(day, 15);
    expect(withBlock).not.toContain("12:00");
    expect(withBlock).not.toContain("12:45");
    expect(withBlock).toContain("13:00");

    await adminQuery(`delete from public.studio_timed_blocks where id=$1`, [block.id]);
    const afterRemoval = await offered(day, 15);
    expect(afterRemoval).not.toContain("12:00");
    expect(afterRemoval).not.toContain("12:45");
    expect(afterRemoval).toContain("13:00");
  });

  it("keeps completed break history when an overlapping retroactive closure is refused", async () => {
    const ruleId = await lunchRule();
    const day = await plusDays(await todayLocal(), -7);
    await adminQuery(
      `insert into public.studio_recurring_break_occurrences
        (rule_id, studio_id, occurrence_date, starts_at, ends_at)
       values ($1,$2,$3::date,$4::timestamptz,$5::timestamptz)`,
      [ruleId, S.studioId, day, await localAt(day, "12:00"), await localAt(day, "13:00")],
    );
    const closure = adminQuery(
      `insert into public.studio_blockouts (id, studio_id, starts_on, ends_on, reason) values ($1,$2,$3,$3,'Retroactive')`,
      [randomUUID(), S.studioId, day],
    );
    await expect(closure).rejects.toMatchObject({ code: "23P01" });
    expect(await hasOccurrence(ruleId, day)).toBe(true);
  });

});
