import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioA, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
let A: SynthStudio | undefined;
let B: SynthStudio;
let serviceId: string;
const owner = () => B.practitioners[0].practitionerId;
const p1 = () => B.practitioners[1].practitionerId;
const p2 = () => B.practitioners[2].practitionerId;
const DATE = "2031-09-15";
const DOW = 1;
const T = (hhmm: string) => `${DATE}T${hhmm}:00.000Z`;
const plus30 = (hhmm: string) => new Date(Date.parse(T(hhmm)) + 30 * 60000).toISOString();
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(`update public.studios set timezone = 'UTC', buffer_minutes = 0 where id = $1`, [B.studioId]);
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Consult',30,0,true) returning id`,
    [randomUUID(), B.studioId],
  );
  serviceId = svc.rows[0].id as string;
  await seedStudioWideOpenAllWeek(B.studioId, "09:00", "17:00");
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
  if (A) await dropSynthStudio(A);
  A = undefined;
});
afterAll(async () => {
  await closePool();
});
const one = (sql: string, args: unknown[]) => adminQuery(sql, args).then((r) => r.rows[0].r as string);
const setSwitch = (actor: string, enabled: boolean) =>
  one(`select public.set_practitioner_hours_enabled($1,$2,$3) r`, [B.studioId, actor, enabled]);
const myHours = (actor: string, scope: string, open = "10:00", close = "14:00") =>
  one(`select public.upsert_availability_day_locked($1,$2,$3,$4,true,$5::time,$6::time) r`, [B.studioId, actor, scope, DOW, open, close]);
const internal = (target: string, hhmm: string) =>
  one(`select public.validate_appointment_availability($1,$2,$3,$4::timestamptz,$5::timestamptz) r`, [B.studioId, target, serviceId, T(hhmm), plus30(hhmm)]);
const publicV2 = (target: string, hhmm: string) =>
  one(`select public.validate_public_booking_slot_v2($1,$2,$3,$4::timestamptz,$5::timestamptz) r`, [B.studioId, target, serviceId, T(hhmm), plus30(hhmm)]);
const reschedule = (target: string, hhmm: string) =>
  one(`select public.validate_public_reschedule_slot($1,$2,$3,$4::timestamptz,$5::timestamptz,null) r`, [B.studioId, target, serviceId, T(hhmm), plus30(hhmm)]);
const candidates = (target: string) =>
  adminQuery(
    `select to_char(c at time zone 'UTC','HH24:MI') t from public.public_booking_slot_candidates_for_practitioner($1,$2::date,30,$3) c order by c`,
    [B.studioId, DATE, target],
  ).then((r) => r.rows.map((x) => x.t as string));
const book = (target: string, hhmm: string) =>
  adminQuery(
    `select result from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
    [B.studioId, owner(), target, B.clientId, serviceId, T(hhmm), hash64()],
  ).then((r) => r.rows[0].result as string, (e: { code?: string }) => `error:${e.code}`);
const HALF_HOURS = Array.from({ length: 24 }, (_, i) => `${String(7 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
describe("0565 — the owner's practitioner-hours switch", () => {
  it("is OFF by default; only the owner can turn it on; with it off a practitioner's hours cannot be saved", async () => {
    const flag = await adminQuery(`select practitioner_hours_enabled f from public.studios where id=$1`, [B.studioId]);
    expect(flag.rows[0].f).toBe(false);
    expect(await myHours(p1(), p1())).toBe("capacity_disabled");
    expect(await setSwitch(p1(), true)).toBe("not_authorized");
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await myHours(p1(), p1())).toBe("ok");
    expect(await myHours(p1(), p2())).toBe("not_authorized");
  });
  it("parity: staff booking, the public practitioner path and public reschedule accept exactly the practitioner's own hours", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await myHours(p1(), p1())).toBe("ok");
    const offered = await candidates(p1());
    expect(offered[0]).toBe("10:00");
    expect(offered.every((t) => t >= "10:00" && t <= "13:30")).toBe(true);
    for (const hhmm of HALF_HOURS) {
      const inWindow = hhmm >= "10:00" && hhmm <= "13:30";
      expect((await internal(p1(), hhmm)) === "ok", `internal ${hhmm}`).toBe(inWindow);
      expect((await publicV2(p1(), hhmm)) === "ok", `public v2 ${hhmm}`).toBe(offered.includes(hhmm));
      const r = await reschedule(p1(), hhmm);
      if (!inWindow) expect(r, `reschedule ${hhmm}`).not.toBe("ok");
      if (offered.includes(hhmm)) expect(r, `reschedule ${hhmm}`).toBe("ok");
    }
    const p2Offered = await candidates(p2());
    expect(p2Offered[0]).toBe("09:00");
    expect(p2Offered.some((t) => t >= "14:00")).toBe(true);
    expect(await internal(p2(), "09:00")).toBe("ok");
  });
  it("editing an appointment follows the practitioner's own hours, not the studio's", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await myHours(p1(), p1(), "10:00", "14:00")).toBe("ok");
    await adminQuery(`update public.studio_availability_default set is_open = false where studio_id = $1 and practitioner_id is null and day_of_week = $2`, [B.studioId, DOW]);
    expect(await book(p1(), "10:00")).toBe("created");
    const edit = async (target: string, hhmm: string) => {
      const a = (await adminQuery(`select id, starts_at, ends_at, practitioner_id from public.appointments where studio_id = $1 and practitioner_id = $2`, [B.studioId, p1()])).rows[0];
      return one(
        `select result r from public.edit_appointment($1,$2,$3,$4,$5,$6,$7,md5(''),$8::timestamptz,$6,30,$9,false,null,false)`,
        [a.id, B.studioId, owner(), a.starts_at, a.ends_at, serviceId, a.practitioner_id, T(hhmm), target],
      );
    };
    expect(await edit(p1(), "15:00")).toBe("outside_availability");
    expect(await edit(p2(), "11:00")).toBe("practitioner_closed");
    expect(await edit(p1(), "11:00")).toBe("edited");
  });
  it("bookings stay studio-wide: no parallel bookings while capacity is off", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await book(p1(), "10:00")).toBe("created");
    expect(await book(p2(), "10:00")).not.toBe("created");
    expect(await book(p1(), "09:00")).toBe("created");
    expect(await myHours(p1(), p1(), "12:00", "16:00")).toBe("ok");
    expect(await book(p1(), "11:00")).not.toBe("created");
  });
  it("blocks and breaks stay studio-wide: a practitioner-scoped break is still refused without capacity", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    await expect(
      adminQuery(
        `select public.create_recurring_break_rule_as($1,$2,'Lunch',array[1],'12:00'::time,'12:30'::time,true,(current_date + 30),$2)`,
        [B.studioId, p1()],
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
  it("turning the switch OFF keeps the saved hours but every reader ignores them again", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await myHours(p1(), p1())).toBe("ok");
    expect(await setSwitch(owner(), false)).toBe("ok");
    const kept = await adminQuery(`select count(*)::int n from public.studio_availability_default where studio_id=$1 and practitioner_id=$2`, [B.studioId, p1()]);
    expect(kept.rows[0].n).toBe(1);
    const offered = await candidates(p1());
    expect(offered[0]).toBe("09:00");
    expect(offered.some((t) => t >= "14:00")).toBe(true);
    expect(await publicV2(p1(), "09:00")).toBe("ok");
    expect(await reschedule(p1(), "09:00")).toBe("ok");
    expect(await internal(p1(), "07:00")).toBe("ok");
  });
  it("off -> on round trip (5 Dec): saved hours and days off survive OFF, owner edits to studio hours do not touch them, and ON restores them", async () => {
    const DAY_OFF = "2031-09-16";
    const personalRows = () =>
      adminQuery(
        `select 'default' k, practitioner_id::text p, day_of_week::text d, is_open, open_time::text o, close_time::text c
           from public.studio_availability_default where studio_id=$1 and practitioner_id is not null
         union all
         select 'override', practitioner_id::text, effective_date::text, is_open, open_time::text, close_time::text
           from public.studio_availability_overrides where studio_id=$1 and practitioner_id is not null
         order by 1,2,3`,
        [B.studioId],
      ).then((r) => r.rows);
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await myHours(p1(), p1())).toBe("ok");
    expect(
      await one(`select public.upsert_availability_override_locked($1,$2,$2,$3::date,false,null,null,null) r`, [B.studioId, p1(), DAY_OFF]),
    ).toBe("ok");
    const before = await personalRows();
    expect(before).toHaveLength(2);
    expect(await setSwitch(owner(), false)).toBe("ok");
    expect(
      await one(`select public.upsert_availability_day_locked($1,$2,null,$3,true,'08:00'::time,'18:00'::time) r`, [B.studioId, owner(), DOW]),
    ).toBe("ok");
    expect(
      await one(`select public.upsert_availability_override_locked($1,$2,null,$3::date,true,'11:00'::time,'16:00'::time,null) r`, [B.studioId, owner(), DAY_OFF]),
    ).toBe("ok");
    expect(await personalRows()).toEqual(before);
    expect((await candidates(p1()))[0]).toBe("08:00");
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await personalRows()).toEqual(before);
    const back = await candidates(p1());
    expect(back[0]).toBe("10:00");
    expect(back.every((t) => t >= "10:00" && t <= "13:30")).toBe(true);
    expect(await publicV2(p1(), "08:00")).not.toBe("ok");
    expect(await publicV2(p1(), "10:00")).toBe("ok");
    const dayOff = await adminQuery(
      `select count(*)::int n from public.public_booking_slot_candidates_for_practitioner($1,$2::date,30,$3)`,
      [B.studioId, DAY_OFF, p1()],
    );
    expect(dayOff.rows[0].n).toBe(0);
  });
  it("public reschedule: the membership gate offers exactly the validator's window, also when the practitioner works LONGER than the studio", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await myHours(p1(), p1(), "08:00", "18:00")).toBe("ok");
    const gate = await adminQuery(
      `select to_char(c at time zone 'UTC','HH24:MI') t from public.public_reschedule_slot_candidates($1,$2::date,30,null,$3) c order by c`,
      [B.studioId, DATE, p1()],
    ).then((r) => r.rows.map((x) => x.t as string));
    expect(gate[0]).toBe("08:00");
    expect(gate.some((t) => t >= "17:00")).toBe(true);
    expect(await reschedule(p1(), "08:00")).toBe("ok");
    expect(await reschedule(p1(), "07:30")).not.toBe("ok");
  });
  it("a time-only move of an inactive practitioner's appointment reads that practitioner's own window (as the move loader offers it)", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    expect(await myHours(p1(), p1())).toBe("ok");
    await adminQuery(`update public.practitioners set active = false where id = $1`, [p1()]);
    expect(await internal(p1(), "10:00")).toBe("ok");
    expect(await internal(p1(), "09:00")).not.toBe("ok");
  });
  it("new functions are service_role only", async () => {
    for (const fn of ["public.studio_practitioner_hours_on(uuid)", "public.set_practitioner_hours_enabled(uuid, uuid, boolean)"]) {
      const r = await adminQuery(
        `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`,
        [fn],
      );
      expect(r.rows[0], fn).toEqual({ a: false, u: false, s: true });
    }
  });
});
describe("0565 — the switch never crosses a studio", () => {
  it("another studio's owner is refused, and each studio's switch moves only its own row", async () => {
    A = await seedSynthStudioA();
    const otherOwner = A.practitioners[0].practitionerId;
    expect(await setSwitch(otherOwner, true)).toBe("not_authorized");
    expect(await one(`select public.set_practitioner_hours_enabled($1,$2,$3) r`, [A.studioId, owner(), true])).toBe("not_authorized");
    expect(await one(`select public.set_practitioner_hours_enabled($1,$2,$3) r`, [A.studioId, otherOwner, true])).toBe("ok");
    const flags = await adminQuery(
      `select id, practitioner_hours_enabled f from public.studios where id = any($1::uuid[])`,
      [[A.studioId, B.studioId]],
    );
    const byId = Object.fromEntries(flags.rows.map((r) => [r.id as string, r.f as boolean]));
    expect(byId).toEqual({ [A.studioId]: true, [B.studioId]: false });
    expect(await myHours(otherOwner, p1())).toBe("not_authorized");
  });
});
describe("0565 — the switch and an hours save serialize on the studio lock", () => {
  it("a practitioner's save that waits behind the owner turning the switch off is refused, never written", async () => {
    expect(await setSwitch(owner(), true)).toBe("ok");
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    try {
      await c1.query("set statement_timeout = '15s'");
      await c1.query("begin");
      const off = await c1.query(`select public.set_practitioner_hours_enabled($1,$2,$3) r`, [B.studioId, owner(), false]);
      expect(off.rows[0].r).toBe("ok");
      let done = false;
      const save = myHours(p1(), p1()).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 200));
      expect(done).toBe(false);
      await c1.query("commit");
      expect(await save).toBe("capacity_disabled");
    } finally {
      await c1.end();
    }
    const rows = await adminQuery(
      `select count(*)::int n from public.studio_availability_default where studio_id=$1 and practitioner_id=$2`,
      [B.studioId, p1()],
    );
    expect(rows.rows[0].n).toBe(0);
  });
});
