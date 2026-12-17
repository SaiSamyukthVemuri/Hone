import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioA, type SynthStudio } from "./helpers/synth-fleet";

// QA-P5-01. The daily cron (app/api/cron/materialize-recurring-breaks) extends
// every active break rule one day further each run by calling
// materialize_recurring_break_rule(rule, today + 386). The rule's own conflict
// check at save time only looks through that same horizon, so an appointment
// further out is invisible when the break is saved. When the cron's horizon
// reaches that appointment, the single overlapping occurrence raises 23P01 and
// the WHOLE call rolls back. Every later run hits the same date, so the rule
// never extends again and the break silently disappears from every day past
// the frozen frontier, including days the public booking page later offers.

let S: SynthStudio;
let serviceId: string;
const TZ = "America/Toronto";
// The function the daily cron route calls to extend a rule (app/api/cron/materialize-recurring-breaks).
const CRON_FN = process.env.QA_CRON_FN ?? "extend_recurring_break_rule";
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

async function todayLocal(): Promise<string> {
  const r = await adminQuery(`select ((now() at time zone $1)::date)::text d`, [TZ]);
  return r.rows[0].d as string;
}
async function plusDays(d: string, n: number): Promise<string> {
  const r = await adminQuery(`select (($1::date) + $2::int)::text d`, [d, n]);
  return r.rows[0].d as string;
}
/** First Tuesday on or after d (a weekday the lunch rule covers). */
async function tuesdayOnOrAfter(d: string): Promise<string> {
  const r = await adminQuery(
    `select (($1::date) + ((2 - extract(dow from $1::date)::int + 7) % 7))::text d`,
    [d],
  );
  return r.rows[0].d as string;
}
async function localNoon(d: string): Promise<string> {
  const r = await adminQuery(`select (($1::date + time '12:00') at time zone $2) t`, [d, TZ]);
  return (r.rows[0].t as Date).toISOString();
}
async function occurrenceDates(ruleId: string): Promise<string[]> {
  const r = await adminQuery(
    `select occurrence_date::text d from public.studio_recurring_break_occurrences
      where rule_id = $1 order by occurrence_date`,
    [ruleId],
  );
  return r.rows.map((x) => x.d as string);
}

beforeEach(async () => {
  S = await seedSynthStudioA();
  await adminQuery(`update public.studios set timezone = $2, buffer_minutes = 0 where id = $1`, [S.studioId, TZ]);
  await seedStudioWideOpenAllWeek(S.studioId, "09:00", "17:00");
  serviceId = (
    await adminQuery(
      `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
       values ($1,$2,'Treatment',60,0,true) returning id`,
      [randomUUID(), S.studioId],
    )
  ).rows[0].id as string;
});
afterEach(async () => {
  if (S) await dropSynthStudio(S);
});
afterAll(async () => {
  await closePool();
});

describe("QA-P5-01: one far-future appointment freezes a recurring break rule", () => {
  it("keeps materializing the other days when one occurrence overlaps an existing appointment", async () => {
    const today = await todayLocal();
    const horizonAtSave = await plusDays(today, 386); // what the settings action passes
    // A client booked a year-plus ahead, at noon on a Tuesday, before any lunch rule existed.
    const apptDay = await tuesdayOnOrAfter(await plusDays(today, 390));
    const booked = await adminQuery(
      `select * from public.create_internal_appointment_v2($1,$2,$2,$3,$4,$5::timestamptz,$6,null,null,false)`,
      [S.studioId, S.practitionerId, S.clientId, serviceId, await localNoon(apptDay), hash64()],
    );
    expect(booked.rows[0].result).toBe("created");

    // The owner adds a weekday lunch break. The save-time conflict check
    // (same horizon the action uses) sees no clash, so the rule is saved.
    const clash = await adminQuery(
      `select * from public.find_recurring_break_conflict($1,null,array[1,2,3,4,5],'12:00','13:00',$2::date,null)`,
      [S.studioId, horizonAtSave],
    );
    expect(clash.rows).toHaveLength(0);
    const ruleId = (
      await adminQuery(
        `select public.create_recurring_break_rule_and_materialize($1,'Lunch',array[1,2,3,4,5],'12:00','13:00',true,$2,$3::date,null) id`,
        [S.studioId, S.practitionerId, horizonAtSave],
      )
    ).rows[0].id as string;
    const before = await occurrenceDates(ruleId);
    expect(before.at(-1)! <= horizonAtSave).toBe(true);

    // A later daily cron run whose horizon now covers the appointment day.
    // (Calling with a further horizon today is the same work that run does.)
    const laterCronHorizon = await plusDays(apptDay, 14);
    const cron = await adminQuery(`select public.${CRON_FN}($1,$2::date)`, [ruleId, laterCronHorizon])
      .then(() => ({ ok: true as const, code: null as string | null }))
      .catch((e) => ({ ok: false as const, code: (e as { code?: string }).code ?? null }));

    const after = await occurrenceDates(ruleId);
    const dayAfterAppt = await plusDays(apptDay, 1); // the Wednesday after: no clash at all
    const slotsThatWednesday = await adminQuery(
      `select to_char(c at time zone $3, 'HH24:MI') t
         from public.public_booking_slot_candidates($1,$2::date,60) c order by c`,
      [S.studioId, dayAfterAppt, TZ],
    );

    // Expected: the cron run succeeds, the clashing Tuesday yields to the
    // existing appointment, and every other weekday keeps its lunch break.
    expect({
      cron,
      wednesdayHasLunch: after.includes(dayAfterAppt),
      noonOfferedThatWednesday: slotsThatWednesday.rows.map((r) => r.t).includes("12:00"),
      appointmentDayHasLunch: after.includes(apptDay),
    }).toEqual({
      cron: { ok: true, code: null },
      wednesdayHasLunch: true,
      noonOfferedThatWednesday: false,
      appointmentDayHasLunch: false,
    });
  });

  it("still refuses a break occurrence over an existing appointment (the appointment is never moved or hidden)", async () => {
    const today = await todayLocal();
    const apptDay = await tuesdayOnOrAfter(await plusDays(today, 390));
    const booked = await adminQuery(
      `select * from public.create_internal_appointment_v2($1,$2,$2,$3,$4,$5::timestamptz,$6,null,null,false)`,
      [S.studioId, S.practitionerId, S.clientId, serviceId, await localNoon(apptDay), hash64()],
    );
    const apptId = booked.rows[0].appointment_id as string;
    const ruleId = (
      await adminQuery(
        `select public.create_recurring_break_rule_and_materialize($1,'Lunch',array[2],'12:00','13:00',true,$2,$3::date,null) id`,
        [S.studioId, S.practitionerId, await plusDays(today, 386)],
      )
    ).rows[0].id as string;
    await adminQuery(`select public.materialize_recurring_break_rule($1,$2::date)`, [ruleId, await plusDays(apptDay, 14)]).catch(() => undefined);
    const appt = await adminQuery(`select status, starts_at from public.appointments where id = $1`, [apptId]);
    expect(appt.rows[0].status).toBe("confirmed");
    const res = await adminQuery(
      `select count(*)::int n from public.studio_calendar_reservations where source_kind='appointment' and source_id=$1`,
      [apptId],
    );
    expect(res.rows[0].n).toBe(1);
  });
});

// QA-P5-02. A weekday lunch break and a full-day blockout on a weekday could not
// coexist: whichever was saved second was refused with 23P01, although the
// calendar already hides breaks on closed dates (docs decision 2026-06-30).
describe("QA-P5-02: a full-day blockout and a recurring break on the same date", () => {
  const blockout = (d: string) =>
    adminQuery(
      `insert into public.studio_blockouts (id, studio_id, starts_on, ends_on, reason) values ($1,$2,$3,$3,'Vacation') returning id`,
      [randomUUID(), S.studioId, d],
    )
      .then((r) => ({ ok: true as const, id: r.rows[0].id as string, code: null as string | null }))
      .catch((e) => ({ ok: false as const, id: null, code: (e as { code?: string }).code ?? null }));
  const lunchRule = (horizon: string) =>
    adminQuery(
      `select public.create_recurring_break_rule_and_materialize($1,'Lunch',array[1,2,3,4,5],'12:00','13:00',true,$2,$3::date,null) id`,
      [S.studioId, S.practitionerId, horizon],
    )
      .then((r) => ({ ok: true as const, id: r.rows[0].id as string, code: null as string | null }))
      .catch((e) => ({ ok: false as const, id: null, code: (e as { code?: string }).code ?? null }));

  it("lets the owner block out a weekday that already has a lunch break, and drops that day's break", async () => {
    const today = await todayLocal();
    const rule = await lunchRule(await plusDays(today, 386));
    expect(rule.ok).toBe(true);
    const vacation = await tuesdayOnOrAfter(await plusDays(today, 30));
    const added = await blockout(vacation);
    expect({ ok: added.ok, code: added.code }).toEqual({ ok: true, code: null });
    const dates = await occurrenceDates(rule.id!);
    expect(dates.includes(vacation)).toBe(false);
    expect(dates.includes(await plusDays(vacation, 1))).toBe(true);
  });

  it("lets the owner save a weekday lunch break when a weekday blockout already exists, skipping the closed day", async () => {
    const today = await todayLocal();
    const vacation = await tuesdayOnOrAfter(await plusDays(today, 30));
    expect((await blockout(vacation)).ok).toBe(true);
    const horizon = await plusDays(today, 386);
    const clash = await adminQuery(
      `select * from public.find_recurring_break_conflict($1,null,array[1,2,3,4,5],'12:00','13:00',$2::date,null)`,
      [S.studioId, horizon],
    );
    expect(clash.rows).toHaveLength(0);
    const rule = await lunchRule(horizon);
    expect({ ok: rule.ok, code: rule.code }).toEqual({ ok: true, code: null });
    const dates = await occurrenceDates(rule.id!);
    expect(dates.includes(vacation)).toBe(false);
    expect(dates.includes(await plusDays(vacation, 1))).toBe(true);
  });

  it("restores the lunch break when the blockout is removed", async () => {
    const today = await todayLocal();
    const rule = await lunchRule(await plusDays(today, 386));
    const vacation = await tuesdayOnOrAfter(await plusDays(today, 30));
    const added = await blockout(vacation);
    expect(added.ok).toBe(true);
    await adminQuery(`delete from public.studio_blockouts where id = $1`, [added.id]);
    expect((await occurrenceDates(rule.id!)).includes(vacation)).toBe(true);
    const res = await adminQuery(
      `select count(*)::int n from public.studio_calendar_reservations r
         join public.studio_recurring_break_occurrences o on r.source_kind='recurring_break_occurrence' and r.source_id=o.id
        where o.rule_id=$1 and o.occurrence_date=$2::date`,
      [rule.id, vacation],
    );
    expect(res.rows[0].n).toBe(1);
  });

  it("does the same for a practitioner-scoped break when practitioner calendars are on", async () => {
    await adminQuery(
      `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true where id = $1`,
      [S.studioId],
    );
    const today = await todayLocal();
    const ruleId = (
      await adminQuery(
        `select public.create_recurring_break_rule_and_materialize($1,'Lunch',array[1,2,3,4,5],'12:00','13:00',true,$2,$3::date,$2) id`,
        [S.studioId, S.practitionerId, await plusDays(today, 386)],
      )
    ).rows[0].id as string;
    const vacation = await tuesdayOnOrAfter(await plusDays(today, 30));
    const added = await blockout(vacation);
    expect({ ok: added.ok, code: added.code }).toEqual({ ok: true, code: null });
    expect((await occurrenceDates(ruleId)).includes(vacation)).toBe(false);
    await adminQuery(`delete from public.studio_blockouts where id = $1`, [added.id]);
    expect((await occurrenceDates(ruleId)).includes(vacation)).toBe(true);
  });

  it("still refuses a blockout over a booked appointment", async () => {
    const today = await todayLocal();
    const day = await tuesdayOnOrAfter(await plusDays(today, 30));
    const r = await adminQuery(
      `select * from public.create_internal_appointment_v2($1,$2,$2,$3,$4,$5::timestamptz,$6,null,null,false)`,
      [S.studioId, S.practitionerId, S.clientId, serviceId, await localNoon(day), hash64()],
    );
    expect(r.rows[0].result).toBe("created");
    expect((await blockout(day)).code).toBe("23P01");
  });
});

// QA-P5-01 follow-through (OPS design decision, 17 Dec 2026): an appointment the extension reaches never
// silently reopens break time. Edge overlap shortens that day's break; a booking strictly inside it skips
// the day and reports it once; a booking covering the whole break reports covered.
describe("QA-P5-01: what the extension does on a day it reaches a booking", () => {
  async function bookAt(day: string, hhmm: string, minutes: number): Promise<void> {
    const svc = (
      await adminQuery(
        `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
         values ($1,$2,$3,$4,0,true) returning id`,
        [randomUUID(), S.studioId, `Treatment ${minutes}`, minutes],
      )
    ).rows[0].id as string;
    const at = (await adminQuery(`select (($1::date + $2::time) at time zone $3) t`, [day, hhmm, TZ])).rows[0].t as Date;
    const r = await adminQuery(
      `select * from public.create_internal_appointment_v2($1,$2,$2,$3,$4,$5::timestamptz,$6,null,null,false)`,
      [S.studioId, S.practitionerId, S.clientId, svc, at.toISOString(), hash64()],
    );
    expect(r.rows[0].result).toBe("created");
  }
  async function lunch(): Promise<string> {
    return (
      await adminQuery(
        `select public.create_recurring_break_rule_and_materialize($1,'Lunch',array[1,2,3,4,5],'12:00','13:00',true,$2,$3::date,null) id`,
        [S.studioId, S.practitionerId, await plusDays(await todayLocal(), 386)],
      )
    ).rows[0].id as string;
  }
  async function extend(ruleId: string, horizon: string) {
    return (
      await adminQuery(`select skipped_on::text d, outcome from public.extend_recurring_break_rule($1,$2::date)`, [ruleId, horizon])
    ).rows as Array<{ d: string; outcome: string }>;
  }
  async function occurrence(ruleId: string, day: string) {
    const r = await adminQuery(
      `select to_char(starts_at at time zone $3,'HH24:MI') s, to_char(ends_at at time zone $3,'HH24:MI') e
         from public.studio_recurring_break_occurrences where rule_id=$1 and occurrence_date=$2::date`,
      [ruleId, day, TZ],
    );
    return r.rows[0] ?? null;
  }
  async function offered15(day: string): Promise<string[]> {
    const r = await adminQuery(
      `select to_char(c at time zone $3,'HH24:MI') t from public.public_booking_slot_candidates($1,$2::date,15) c order by c`,
      [S.studioId, day, TZ],
    );
    return r.rows.map((x) => x.t as string);
  }

  it("shortens the break past an appointment on its start edge and keeps the rest unavailable", async () => {
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 390));
    await bookAt(day, "11:30", 60);
    const ruleId = await lunch();
    expect(await extend(ruleId, await plusDays(day, 1))).toEqual([{ d: day, outcome: "shortened" }]);
    expect(await occurrence(ruleId, day)).toEqual({ s: "12:30", e: "13:00" });
    const slots = await offered15(day);
    expect(slots).not.toContain("12:30");
    expect(slots).not.toContain("12:45");
    expect(slots).toContain("13:00");
  });

  it("shortens the break before an appointment on its end edge", async () => {
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 390));
    await bookAt(day, "12:30", 60);
    const ruleId = await lunch();
    expect(await extend(ruleId, await plusDays(day, 1))).toEqual([{ d: day, outcome: "shortened" }]);
    expect(await occurrence(ruleId, day)).toEqual({ s: "12:00", e: "12:30" });
    expect(await offered15(day)).not.toContain("12:00");
  });

  it("skips and reports, once, a day with an appointment strictly inside the break", async () => {
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 390));
    await bookAt(day, "12:15", 30);
    const ruleId = await lunch();
    expect(await extend(ruleId, await plusDays(day, 1))).toEqual([{ d: day, outcome: "skipped" }]);
    expect(await occurrence(ruleId, day)).toBeNull();
    expect(await occurrence(ruleId, await plusDays(day, 1))).toEqual({ s: "12:00", e: "13:00" });
    // The next night reaches the same day again without reporting it a second time.
    expect(await extend(ruleId, await plusDays(day, 2))).toEqual([]);
  });

  it("reports covered when an appointment fills the whole break", async () => {
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 390));
    await bookAt(day, "12:00", 60);
    const ruleId = await lunch();
    expect(await extend(ruleId, await plusDays(day, 1))).toEqual([{ d: day, outcome: "covered" }]);
    expect(await occurrence(ruleId, day)).toBeNull();
  });

  it("with practitioner calendars on, reports a studio-wide break shortened around one practitioner's booking", async () => {
    // Every practitioner's copy of a studio-wide break is rebuilt from the one occurrence range, so one
    // practitioner's booking cannot clip only their copy. The opened slice for the others is reported.
    const second = randomUUID();
    await adminQuery(
      `insert into public.practitioners (id, studio_id, display_name, email, role, active)
       values ($1,$2,'Second','second-${randomUUID().slice(0, 8)}@harness.local','practitioner',true)`,
      [second, S.studioId],
    );
    await adminQuery(
      `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true where id = $1`,
      [S.studioId],
    );
    const day = await tuesdayOnOrAfter(await plusDays(await todayLocal(), 390));
    await bookAt(day, "11:30", 60);
    const ruleId = await lunch();
    expect(await extend(ruleId, await plusDays(day, 1))).toEqual([{ d: day, outcome: "shortened_shared" }]);
    expect(await occurrence(ruleId, day)).toEqual({ s: "12:30", e: "13:00" });
    const copies = await adminQuery(
      `select r.resource_key, to_char(r.starts_at at time zone $3,'HH24:MI') s
         from public.studio_calendar_reservations r
         join public.studio_recurring_break_occurrences o on r.source_kind='recurring_break_occurrence' and r.source_id=o.id
        where o.rule_id=$1 and o.occurrence_date=$2::date order by r.resource_key`,
      [ruleId, day, TZ],
    );
    expect(copies.rows.map((r) => r.s)).toEqual(["12:30", "12:30"]);
  });

  it("refuses a closure today once today's break has begun (begun breaks are history)", async () => {
    const ruleId = await lunch();
    const today = await todayLocal();
    await adminQuery(
      `insert into public.studio_recurring_break_occurrences (rule_id, studio_id, occurrence_date, starts_at, ends_at)
       values ($1,$2,$3::date, now() - interval '10 minutes', now() + interval '50 minutes')
       on conflict on constraint studio_recurring_break_occurrences_rule_date_unique
       do update set starts_at = excluded.starts_at, ends_at = excluded.ends_at`,
      [ruleId, S.studioId, today],
    );
    const closure = adminQuery(
      `insert into public.studio_blockouts (id, studio_id, starts_on, ends_on, reason) values ($1,$2,$3,$3,'Closed')`,
      [randomUUID(), S.studioId, today],
    );
    await expect(closure).rejects.toMatchObject({ code: "23P01" });
  });
});

describe("strict and extending break commands stay server-only", () => {
  it("keeps the strict command and the cron command service-only and their helpers private", async () => {
    for (const [command, allowsService] of [
      ["materialize_recurring_break_rule(uuid,date)", true],
      ["extend_recurring_break_rule(uuid,date)", true],
      ["materialize_recurring_break_rule_core(uuid,date,date,boolean)", false],
      ["recurring_break_scope_overlaps_reservation(uuid,uuid,timestamptz,timestamptz,text)", false],
    ] as const) {
      const { rows } = await adminQuery(
        `select has_function_privilege('anon', $1::text, 'execute') as anon,
                has_function_privilege('authenticated', $1::text, 'execute') as authenticated,
                has_function_privilege('service_role', $1::text, 'execute') as service_role`,
        [`public.${command}`],
      );
      expect(rows).toEqual([{ anon: false, authenticated: false, service_role: allowsService }]);
    }
  });
});
