// 0753: a practitioner changes their own hours, dates and blocked time through the real server actions, and nobody else's.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminQuery, asRole, asUser, closePool, enableFrontDesk } from "./helpers/harness";
import { form, signedIn } from "./helpers/signed-in-actions";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: async () => (await import("./helpers/signed-in-actions")).userClient() }));
vi.mock("@/lib/supabase/admin-server", async () => ({ createAdminClient: (await import("./helpers/signed-in-actions")).serviceClient }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<object>()), getCurrentPractitionerWithStudio: (await import("./helpers/signed-in-actions")).currentPractitioner }));
const actions = () => import("@/app/(app)/settings/availability/actions");

const DATE = "2031-09-15";
const DOW = String(new Date(`${DATE}T12:00:00Z`).getUTCDay());
let studio: SynthStudio;
let other: SynthStudio;
const id = (i: number) => studio.practitioners[i].practitionerId;
const [OWNER, ME, COLLEAGUE] = [0, 1, 2];

beforeEach(async () => {
  [studio, other] = [await seedSynthStudioB(), await seedSynthStudioB()];
  for (const s of [studio, other]) {
    await adminQuery(
      `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true,
         timezone = 'UTC', buffer_minutes = 0 where id = $1`, [s.studioId]);
    await seedStudioWideOpenAllWeek(s.studioId, "09:00", "17:00");
  }
  signInAs(ME);
});
afterEach(async () => {
  for (const s of [studio, other]) if (s) await dropSynthStudio(s);
});
afterAll(closePool);

function signInAs(i: number) {
  Object.assign(signedIn, { userId: studio.practitioners[i].userId, studioId: studio.studioId });
}
async function schedule(s = studio) {
  const week = await adminQuery(
    `select practitioner_id p, day_of_week d, is_open, open_time::text o, close_time::text c from public.studio_availability_default
      where studio_id = $1 order by p nulls first, d`, [s.studioId]);
  const dates = await adminQuery(
    `select id, practitioner_id p, effective_date::text d, is_open from public.studio_availability_overrides where studio_id = $1 order by d, p nulls first`, [s.studioId]);
  const blocks = await adminQuery(
    `select id, practitioner_id p, starts_at, ends_at, category from public.studio_timed_blocks where studio_id = $1 order by id`, [s.studioId]);
  return { week: week.rows, dates: dates.rows, blocks: blocks.rows };
}
const hours = (who: string, open = "11:00", close = "15:00") =>
  form({ practitioner_id: who, day_of_week: DOW, is_open: "true", open_time: open, close_time: close });
const dayOff = (who: string) => form({ practitioner_id: who, effective_date: DATE, is_open: "false" });
const block = (extra: Record<string, string> = {}) =>
  form({ date: DATE, start_local: "12:00", end_local: "13:00", category: "personal", private_note: "", ...extra });

const COMMANDS = {
  day: (s: string, actor: string, scope: string | null) =>
    [`select public.upsert_availability_day_locked($1,$2,$3,1,true,'10:00','12:00') r`, [s, actor, scope]] as const,
  resetDay: (s: string, actor: string, scope: string | null) =>
    [`select public.delete_availability_day_locked($1,$2,$3,1) r`, [s, actor, scope]] as const,
  date: (s: string, actor: string, scope: string | null) =>
    [`select public.upsert_availability_override_locked($1,$2,$3,'${DATE}',false,null,null,null) r`, [s, actor, scope]] as const,
  resetDate: (s: string, actor: string, scope: string | null) =>
    [`select public.delete_availability_override_locked($1,$2,null,$3,'${DATE}') r`, [s, actor, scope]] as const,
};
const everyCommand = async (s: string, actor: string, scope: string | null) => {
  const out: string[] = [];
  for (const c of Object.values(COMMANDS)) out.push((await adminQuery(...(c(s, actor, scope) as unknown as [string, unknown[]]))).rows[0].r);
  return [...new Set(out)];
};

describe("the database commands", () => {
  it("accept the practitioner's own schedule", async () => {
    expect(await everyCommand(studio.studioId, id(ME), id(ME))).toEqual(["ok"]);
  });
  it("still accept every schedule from the owner", async () => {
    expect(await everyCommand(studio.studioId, id(OWNER), id(COLLEAGUE))).toEqual(["ok"]);
    expect(await everyCommand(studio.studioId, id(OWNER), id(OWNER))).toEqual(["ok"]);
  });
  it("refuse a colleague, the whole studio, another studio, a receptionist, a removed practitioner and an unknown person, and write nothing", async () => {
    await enableFrontDesk(studio.studioId);
    const desk = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [desk, `desk-${desk.slice(0, 8)}@harness.local`]);
    const deskRow = (await adminQuery(
      `insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1, $2, 'Desk', true) returning id`, [studio.studioId, desk])).rows[0].id as string;
    await adminQuery(`update public.practitioners set active = false where id = $1`, [id(COLLEAGUE)]);
    const before = [await schedule(), await schedule(other)];
    const refused = ["not_authorized"];
    expect(await everyCommand(studio.studioId, id(ME), id(OWNER))).toEqual(refused);
    expect(await everyCommand(studio.studioId, id(ME), null)).toEqual(refused);
    expect(await everyCommand(other.studioId, id(ME), id(ME))).toEqual(refused);
    expect(await everyCommand(other.studioId, id(ME), other.practitioners[ME].practitionerId)).toEqual(refused);
    for (const person of [deskRow, desk, randomUUID()]) expect(await everyCommand(studio.studioId, person, person)).toEqual(refused);
    expect(await everyCommand(studio.studioId, id(COLLEAGUE), id(COLLEAGUE))).toEqual(refused);
    expect([await schedule(), await schedule(other)]).toEqual(before);
    await adminQuery(`delete from auth.users where id = $1`, [desk]);
  });
  it("keep deleting a date by its row id with the owner, even for the practitioner's own row", async () => {
    await everyCommand(studio.studioId, id(OWNER), null);
    for (const scope of [null, id(ME)]) {
      await adminQuery(`select public.upsert_availability_override_locked($1,$2,$3,$4,false,null,null,null)`, [studio.studioId, id(OWNER), scope, DATE]);
    }
    const before = await schedule();
    expect(before.dates).toHaveLength(2);
    for (const row of before.dates) {
      const r = await adminQuery(`select public.delete_availability_override_locked($1,$2,$3,$2,$4) r`, [studio.studioId, id(ME), row.id, DATE]);
      expect(r.rows[0].r).toBe("not_authorized");
    }
    expect(await schedule()).toEqual(before);
  });
  it("cannot be called by anyone signed in or signed out, and the tables still take no direct write from a practitioner", async () => {
    const all = [...Object.values(COMMANDS).map((c) => c(studio.studioId, id(ME), id(ME))),
      [`select public.lock_studio_and_assert_schedule_editor($1,$2,$3)`, [studio.studioId, id(ME), id(ME)]] as const];
    for (const [sql, params] of all) {
      for (const role of ["anon", "authenticated"] as const) {
        await expect(asRole(role, (q) => q(sql, [...params])), `${role} ${sql}`).rejects.toMatchObject({ code: "42501" });
      }
    }
    await expect(asUser(studio.practitioners[ME].userId, (q) => q(
      `insert into public.studio_availability_default (studio_id, practitioner_id, day_of_week, is_open) values ($1,$2,1,false)`, [studio.studioId, id(ME)]),
    )).rejects.toMatchObject({ code: "42501" });
  });
});

const NONE_OUTSIDE = { ok: true, outsideHours: { checked: true, visits: [] } };

describe("the server actions, signed in as a practitioner", () => {
  it("save, customize and reset their own week and dates", async () => {
    const a = await actions();
    expect(await a.upsertScopedDayDefaultAction(hours(id(ME)))).toEqual(NONE_OUTSIDE);
    expect(await a.upsertScopedOverrideAction(dayOff(id(ME)))).toEqual(NONE_OUTSIDE);
    let s = await schedule();
    expect(s.week.filter((r) => r.p)).toEqual([{ p: id(ME), d: Number(DOW), is_open: true, o: "11:00:00", c: "15:00:00" }]);
    expect(s.dates).toMatchObject([{ p: id(ME), d: DATE, is_open: false }]);
    expect(await a.resetPractitionerDayAction(hours(id(ME)))).toEqual(NONE_OUTSIDE);
    expect(await a.resetPractitionerOverrideAction(dayOff(id(ME)))).toEqual(NONE_OUTSIDE);
    expect(await a.customizePractitionerWeekAction(form({ practitioner_id: id(ME) }))).toEqual(NONE_OUTSIDE);
    s = await schedule();
    expect([s.week.filter((r) => r.p === id(ME)).length, s.dates.length]).toEqual([7, 0]);
    expect(await a.resetPractitionerWeekAction(form({ practitioner_id: id(ME) }))).toEqual(NONE_OUTSIDE);
    expect((await schedule()).week.filter((r) => r.p)).toEqual([]);
  });

  it("refuse a colleague's schedule and the studio's, and change nothing", async () => {
    signInAs(OWNER);
    const a = await actions();
    expect(await a.createTimedBlockAction(block({ practitioner_id: id(COLLEAGUE) }))).toEqual({ ok: true });
    expect(await a.createTimedBlockAction(block({ practitioner_id: "", start_local: "15:00", end_local: "15:30" }))).toEqual({ ok: true });
    expect(await a.upsertScopedOverrideAction(dayOff(id(COLLEAGUE)))).toEqual(NONE_OUTSIDE);
    const before = await schedule();
    expect(before.blocks).toHaveLength(2);
    signInAs(ME);
    for (const who of [id(COLLEAGUE), id(OWNER), "", other.practitioners[ME].practitionerId]) {
      for (const run of [a.upsertScopedDayDefaultAction, a.resetPractitionerDayAction]) expect(await run(hours(who))).toMatchObject({ ok: false });
      for (const run of [a.upsertScopedOverrideAction, a.resetPractitionerOverrideAction]) expect(await run(dayOff(who))).toMatchObject({ ok: false });
      for (const run of [a.customizePractitionerWeekAction, a.resetPractitionerWeekAction]) expect(await run(form({ practitioner_id: who }))).toMatchObject({ ok: false });
    }
    for (const b of before.blocks) {
      expect(await a.updateTimedBlockAction(block({ id: b.id, start_local: "13:00", end_local: "14:00" }))).toMatchObject({ ok: false });
      expect(await a.deleteTimedBlockAction(form({ id: b.id }))).toMatchObject({ ok: false });
    }
    await expect(a.createBlockoutAction(form({ starts_on: DATE, ends_on: DATE }))).rejects.toThrow(/owner/);
    await expect(a.createRecurringBreakRuleAction(form({ practitioner_id: id(ME) }))).rejects.toThrow(/owner/);
    expect(await schedule()).toEqual(before);
  });

  it("add, move and remove their own blocked time; a colleague's id in the form still lands on themselves", async () => {
    const a = await actions();
    expect(await a.createTimedBlockAction(block({ practitioner_id: id(COLLEAGUE) }))).toEqual({ ok: true });
    const [made] = (await schedule()).blocks;
    expect(made.p).toBe(id(ME));
    expect(await a.updateTimedBlockAction(block({ id: made.id, start_local: "13:00", end_local: "14:00", practitioner_id: id(COLLEAGUE) }))).toEqual({ ok: true });
    expect((await schedule()).blocks).toMatchObject([{ id: made.id, p: id(ME), starts_at: new Date(`${DATE}T13:00:00Z`) }]);
    expect(await a.deleteTimedBlockAction(form({ id: made.id }))).toEqual({ ok: true });
    expect((await schedule()).blocks).toEqual([]);
  });

  it("are refused when the studio does not use separate schedules", async () => {
    await adminQuery(`update public.studios set practitioner_capacity_booking_enabled = false, practitioner_capacity_enabled = false where id = $1`, [studio.studioId]);
    const a = await actions();
    expect(await a.upsertScopedDayDefaultAction(hours(id(ME)))).toMatchObject({ ok: false });
    await expect(a.createTimedBlockAction(block())).rejects.toThrow(/owner/);
    expect((await schedule()).week.filter((r) => r.p)).toEqual([]);
  });
});

describe("booking", () => {
  const offered = async (who: string) => (await adminQuery(
    `select to_char(t at time zone 'UTC', 'HH24:MI') t from public.public_booking_slot_candidates_for_practitioner($1,$2,30,$3) t order by 1`,
    [studio.studioId, DATE, who])).rows.map((r) => r.t as string);

  it("follows the practitioner's own hours and leaves a booked visit and the colleague's day untouched", async () => {
    const mineId = randomUUID();
    for (const [visitId, who, from, to] of [[mineId, id(ME), "09:00", "10:00"], [randomUUID(), id(COLLEAGUE), "10:00", "11:00"]]) {
      await adminQuery(
        `insert into public.appointments (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
         values ($1,$2,$3,$4,$5,$6,60,0,$6,'confirmed')`,
        [visitId, studio.studioId, studio.clientId, who, `${DATE}T${from}:00Z`, `${DATE}T${to}:00Z`]);
    }
    const onlyMine = { ok: true, outsideHours: { checked: true, visits: [expect.objectContaining({ id: mineId, practitioner: null })] } };
    const visit = () => adminQuery(`select to_jsonb(a) v from public.appointments a where studio_id = $1 order by id`, [studio.studioId]).then((r) => r.rows);
    const [before, colleague] = [await visit(), await offered(id(COLLEAGUE))];
    const a = await actions();
    expect(await a.upsertScopedDayDefaultAction(hours(id(ME)))).toEqual(onlyMine);
    const mine = await offered(id(ME));
    expect([mine[0], mine.at(-1)]).toEqual(["11:00", "14:00"]);
    expect(await a.upsertScopedOverrideAction(dayOff(id(ME)))).toEqual(onlyMine);
    expect(await offered(id(ME))).toEqual([]);
    expect(await offered(id(COLLEAGUE))).toEqual(colleague);
    expect(colleague[0]).toBe("09:00");
    expect(await visit()).toEqual(before);
  });
});
