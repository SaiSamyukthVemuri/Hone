import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioA, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
let B: SynthStudio;
let A: SynthStudio | undefined;
let serviceId: string;
const owner = () => B.practitioners[0].practitionerId;
const me = () => B.practitioners[1].practitionerId;
const colleague = () => B.practitioners[2].practitionerId;
const DATE = "2031-09-15";
const DOW = 1;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = true,
       practitioner_capacity_booking_enabled = true, timezone = 'UTC', buffer_minutes = 0 where id = $1`,
    [B.studioId],
  );
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Consult',60,0,true) returning id`,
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
const dayUpsert = (actor: string, scope: string | null, open = "10:00", close = "14:00") =>
  one(`select public.upsert_availability_day_locked($1,$2,$3,$4,true,$5::time,$6::time) r`, [B.studioId, actor, scope, DOW, open, close]);
const dayDelete = (actor: string, scope: string | null) =>
  one(`select public.delete_availability_day_locked($1,$2,$3,null) r`, [B.studioId, actor, scope]);
const overrideUpsert = (actor: string, scope: string | null, date = DATE) =>
  one(`select public.upsert_availability_override_locked($1,$2,$3,$4,false,null,null,null) r`, [B.studioId, actor, scope, date]);
const overrideDeleteById = (actor: string, id: string) =>
  one(`select public.delete_availability_override_locked($1,$2,$3,null,null) r`, [B.studioId, actor, id]);
const overrideDeleteByDate = (actor: string, scope: string | null) =>
  one(`select public.delete_availability_override_locked($1,$2,null,$3,$4) r`, [B.studioId, actor, scope, DATE]);
const weekSave = (actor: string, scope: string | null) =>
  one(`select public.save_weekly_availability_as($1,$2,$3,$4::jsonb) r`, [
    B.studioId, actor, scope,
    JSON.stringify(Array.from({ length: 7 }, (_, d) => ({ day_of_week: d, is_open: true, open_time: "08:00", close_time: "12:00" }))),
  ]);
const rowCount = (table: string, scope: string | null) =>
  adminQuery(`select count(*)::int n from public.${table} where studio_id=$1 and practitioner_id is not distinct from $2`, [B.studioId, scope])
    .then((r) => r.rows[0].n as number);
const breakCreate = (actor: string, scope: string | null) =>
  adminQuery(
    `select public.create_recurring_break_rule_as($1,$2,'Lunch',array[2],'12:00'::time,'12:30'::time,true,(current_date + 30),$3) r`,
    [B.studioId, actor, scope],
  ).then((r) => r.rows[0].r as string);
const breakUpdate = (actor: string, id: string, scope: string | null) =>
  adminQuery(
    `select public.update_recurring_break_rule_as($1,$2,$3,'Lunch',array[2],'12:30'::time,'13:00'::time,true,(current_date + 30),$4)`,
    [id, B.studioId, actor, scope],
  );
const breakDelete = (actor: string, id: string) =>
  adminQuery(`select public.delete_recurring_break_rule_as($1,$2,$3)`, [id, B.studioId, actor]);
const refused = async (p: Promise<unknown>) => {
  await expect(p).rejects.toMatchObject({ code: "42501" });
};
describe("0564 — the owner-or-self editor rule, in the database", () => {
  it("a practitioner writes their own weekly hours, day off and full week", async () => {
    expect(await dayUpsert(me(), me())).toBe("ok");
    expect(await overrideUpsert(me(), me())).toBe("ok");
    expect(await weekSave(me(), me())).toBe("ok");
    expect(await rowCount("studio_availability_default", me())).toBe(7);
    expect(await overrideDeleteByDate(me(), me())).toBe("ok");
    expect(await dayDelete(me(), me())).toBe("ok");
    expect(await rowCount("studio_availability_default", me())).toBe(0);
  });
  it("a practitioner is refused for a colleague and for the studio-wide scope, and nothing is written", async () => {
    expect(await dayUpsert(me(), colleague())).toBe("not_authorized");
    expect(await dayUpsert(me(), null)).toBe("not_authorized");
    expect(await overrideUpsert(me(), colleague())).toBe("not_authorized");
    expect(await overrideUpsert(me(), null)).toBe("not_authorized");
    expect(await weekSave(me(), colleague())).toBe("not_authorized");
    expect(await weekSave(me(), null)).toBe("not_authorized");
    expect(await dayDelete(me(), colleague())).toBe("not_authorized");
    expect(await rowCount("studio_availability_default", colleague())).toBe(0);
    expect(await rowCount("studio_availability_overrides", colleague())).toBe(0);
    expect(await rowCount("studio_availability_overrides", null)).toBe(0);
  });
  it("a colleague's or the studio's date override cannot be deleted by id or by date", async () => {
    expect(await overrideUpsert(owner(), colleague())).toBe("ok");
    expect(await overrideUpsert(owner(), null, "2031-09-16")).toBe("ok");
    const ids = await adminQuery(
      `select id, practitioner_id from public.studio_availability_overrides where studio_id=$1`,
      [B.studioId],
    );
    for (const row of ids.rows) expect(await overrideDeleteById(me(), row.id as string)).toBe("not_authorized");
    expect(await overrideDeleteByDate(me(), colleague())).toBe("not_authorized");
    expect(await rowCount("studio_availability_overrides", colleague())).toBe(1);
    expect(await rowCount("studio_availability_overrides", null)).toBe(1);
  });
  it("the owner writes any practitioner's scope and the studio-wide scope", async () => {
    expect(await dayUpsert(owner(), colleague())).toBe("ok");
    expect(await overrideUpsert(owner(), me())).toBe("ok");
    expect(await weekSave(owner(), colleague())).toBe("ok");
    expect(await dayUpsert(owner(), null, "09:00", "17:00")).toBe("ok");
  });
  it("an inactive practitioner and an unknown actor are refused", async () => {
    await adminQuery(`update public.practitioners set active=false where id=$1`, [me()]);
    expect(await dayUpsert(me(), me())).toBe("not_authorized");
    expect(await dayUpsert(randomUUID(), me())).toBe("not_authorized");
  });
  it("scoped writes still need per-practitioner scheduling on", async () => {
    await adminQuery(
      `update public.studios set practitioner_capacity_booking_enabled=false, practitioner_capacity_enabled=false where id=$1`,
      [B.studioId],
    );
    expect(await dayUpsert(me(), me())).toBe("capacity_disabled");
    expect(await weekSave(me(), me())).toBe("capacity_disabled");
  });
  it("repeating breaks: own scope only, and an existing colleague's rule is refused even with the caller's own scope", async () => {
    const mine = await breakCreate(me(), me());
    expect(mine).toMatch(/^[0-9a-f-]{36}$/);
    await refused(breakCreate(me(), colleague()));
    await refused(breakCreate(me(), null));
    const theirs = await breakCreate(owner(), colleague());
    await refused(breakUpdate(me(), theirs, me()));
    await refused(breakDelete(me(), theirs));
    await refused(breakUpdate(me(), mine, colleague()));
    await breakUpdate(me(), mine, me());
    await breakDelete(me(), mine);
    const left = await adminQuery(`select practitioner_id from public.studio_recurring_break_rules where studio_id=$1`, [B.studioId]);
    expect(left.rows.map((r) => r.practitioner_id)).toEqual([colleague()]);
  });
  it("closing a booked day saves the change and leaves the appointment exactly as booked", async () => {
    const booked = await adminQuery(
      `select result, appointment_id from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
      [B.studioId, owner(), me(), B.clientId, serviceId, `${DATE}T10:00:00.000Z`, hash64()],
    );
    expect(booked.rows[0].result).toBe("created");
    const before = await adminQuery(`select status, starts_at, ends_at, practitioner_id from public.appointments where id=$1`, [booked.rows[0].appointment_id]);
    expect(await overrideUpsert(me(), me())).toBe("ok");
    expect(await dayUpsert(me(), me(), "13:00", "15:00")).toBe("ok");
    const after = await adminQuery(`select status, starts_at, ends_at, practitioner_id from public.appointments where id=$1`, [booked.rows[0].appointment_id]);
    expect(after.rows).toEqual(before.rows);
  });
  it("the booking engine reads the practitioner's saved hours", async () => {
    expect(await dayUpsert(me(), me(), "10:00", "14:00")).toBe("ok");
    const book = (start: string) =>
      adminQuery(
        `select result from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
        [B.studioId, owner(), me(), B.clientId, serviceId, `${DATE}T${start}:00.000Z`, hash64()],
      ).then((r) => r.rows[0].result as string);
    expect(await book("09:00")).not.toBe("created");
    expect(await book("10:00")).toBe("created");
    expect(await book("13:30")).not.toBe("created");
  });
  it("every 0564 command is service_role only", async () => {
    const fns = [
      "public.schedule_editor_allowed(uuid, uuid, uuid)",
      "public.lock_studio_and_assert_schedule_editor(uuid, uuid, uuid)",
      "public.upsert_availability_day_locked(uuid, uuid, uuid, integer, boolean, time, time)",
      "public.delete_availability_day_locked(uuid, uuid, uuid, integer)",
      "public.upsert_availability_override_locked(uuid, uuid, uuid, date, boolean, time, time, text)",
      "public.delete_availability_override_locked(uuid, uuid, uuid, uuid, date)",
      "public.save_weekly_availability_as(uuid, uuid, uuid, jsonb)",
      "public.create_recurring_break_rule_as(uuid, uuid, text, integer[], time, time, boolean, date, uuid)",
      "public.update_recurring_break_rule_as(uuid, uuid, uuid, text, integer[], time, time, boolean, date, uuid)",
      "public.delete_recurring_break_rule_as(uuid, uuid, uuid)",
    ];
    for (const fn of fns) {
      const r = await adminQuery(
        `select has_function_privilege('anon', $1, 'execute') a,
                has_function_privilege('authenticated', $1, 'execute') u,
                has_function_privilege('service_role', $1, 'execute') s`,
        [fn],
      );
      expect(r.rows[0], fn).toEqual({ a: false, u: false, s: true });
    }
  });
});
describe("0564 — no write crosses a studio", () => {
  it("another studio's owner is refused in this studio, and this studio's scope cannot name their practitioner", async () => {
    A = await seedSynthStudioA();
    const otherOwner = A.practitioners[0].practitionerId;
    expect(await dayUpsert(otherOwner, null)).toBe("not_authorized");
    expect(await dayUpsert(otherOwner, me())).toBe("not_authorized");
    expect(await overrideUpsert(otherOwner, me())).toBe("not_authorized");
    expect(await weekSave(otherOwner, me())).toBe("not_authorized");
    await refused(breakCreate(otherOwner, me()));
    expect(await dayUpsert(owner(), otherOwner)).toBe("invalid_practitioner");
    expect(await rowCount("studio_availability_default", me())).toBe(0);
    expect(await rowCount("studio_availability_overrides", me())).toBe(0);
  });
  it("another studio's owner cannot touch this studio's override or break by id, even naming their own studio", async () => {
    A = await seedSynthStudioA();
    const otherOwner = A.practitioners[0].practitionerId;
    expect(await overrideUpsert(owner(), me())).toBe("ok");
    const rule = await breakCreate(owner(), me());
    const override = (await adminQuery(`select id from public.studio_availability_overrides where studio_id=$1`, [B.studioId])).rows[0].id as string;
    const inA = (sql: string, args: unknown[]) => adminQuery(sql, args).then((r) => r.rows[0]?.r as string | undefined, (e: { code?: string }) => e.code);
    expect(await inA(`select public.delete_availability_override_locked($1,$2,$3,null,null) r`, [A.studioId, otherOwner, override])).not.toBe("ok");
    await inA(`select public.delete_recurring_break_rule_as($1,$2,$3) r`, [rule, A.studioId, otherOwner]);
    await inA(`select public.update_recurring_break_rule_as($1,$2,$3,'Taken',array[2],'12:30'::time,'13:00'::time,true,(current_date + 30),null) r`, [rule, A.studioId, otherOwner]);
    expect(await rowCount("studio_availability_overrides", me())).toBe(1);
    const left = await adminQuery(`select practitioner_id, label from public.studio_recurring_break_rules where id=$1`, [rule]);
    expect(left.rows).toEqual([{ practitioner_id: me(), label: "Lunch" }]);
  });
});
describe("0564 — roles other than owner and practitioner", () => {
  it("a receptionist cannot write even a scope naming themselves", async () => {
    await adminQuery(`update public.practitioners set role='receptionist' where id=$1`, [colleague()]);
    expect(await dayUpsert(colleague(), colleague())).toBe("not_authorized");
    expect(await weekSave(colleague(), colleague())).toBe("not_authorized");
    await refused(breakCreate(colleague(), colleague()));
    expect(await rowCount("studio_availability_default", colleague())).toBe(0);
  });
});
describe("0564 — concurrent saves serialize on the studio lock", () => {
  it("a second week save waits for the first and the later week is what remains", async () => {
    const week = (open: string) => JSON.stringify(Array.from({ length: 7 }, (_, d) => ({ day_of_week: d, is_open: true, open_time: open, close_time: "15:00" })));
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    try {
      await c1.query("set statement_timeout = '15s'");
      await c1.query("begin");
      const first = await c1.query(`select public.save_weekly_availability_as($1,$2,$3,$4::jsonb) r`, [B.studioId, me(), me(), week("08:00")]);
      expect(first.rows[0].r).toBe("ok");
      let done = false;
      const second = one(`select public.save_weekly_availability_as($1,$2,$3,$4::jsonb) r`, [B.studioId, owner(), me(), week("10:00")])
        .then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 200));
      expect(done).toBe(false);
      await c1.query("commit");
      expect(await second).toBe("ok");
    } finally {
      await c1.end();
    }
    const rows = await adminQuery(
      `select distinct open_time::text o from public.studio_availability_default where studio_id=$1 and practitioner_id=$2`,
      [B.studioId, me()],
    );
    expect(rows.rows).toEqual([{ o: "10:00:00" }]);
  });
});
