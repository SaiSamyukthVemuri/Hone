import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioA, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "../../e2e/helpers/local-env";
import { getPublicSlots, publicRangeContext, type PublicSlotStudio } from "@/lib/booking/public-slots";
import { loadPublicSlotsByDate } from "@/lib/booking/public-slot-range";
import type { Studio } from "@/lib/types/database";
const supabase = new PostgrestClient(`${E2E_SUPABASE_URL}/rest/v1`, {
  headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}` },
}) as unknown as SupabaseClient;
let B: SynthStudio;
let serviceId: string;
const owner = () => B.practitioners[0].practitionerId;
const p1 = () => B.practitioners[1].practitionerId;
const p2 = () => B.practitioners[2].practitionerId;
let DATE: string;
const DOW = 1;
const DURATION = 30;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00.000Z`;
beforeAll(async () => {
  const r = await adminQuery(
    `select (current_date + ((8 - extract(dow from current_date)::int) % 7) + 14)::text d`,
    [],
  );
  DATE = r.rows[0].d as string;
});
beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set timezone = 'UTC', buffer_minutes = 0, public_booking_horizon_months = 12 where id = $1`,
    [B.studioId],
  );
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Consult',$3,0,true) returning id`,
    [randomUUID(), B.studioId, DURATION],
  );
  serviceId = svc.rows[0].id as string;
  await seedStudioWideOpenAllWeek(B.studioId, "09:00", "17:00");
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
});
afterAll(async () => {
  await closePool();
});
const one = (sql: string, args: unknown[]) => adminQuery(sql, args).then((r) => r.rows[0].r as string);
const setSwitch = (enabled: boolean) =>
  one(`select public.set_practitioner_hours_enabled($1,$2,$3) r`, [B.studioId, owner(), enabled]);
const setChoice = (on: boolean) =>
  adminQuery(`update public.studios set public_practitioner_choice_enabled = $2 where id = $1`, [B.studioId, on]);
const ownHours = (who: string, open: string, close: string) =>
  one(`select public.upsert_availability_day_locked($1,$2,$2,$3,true,$4::time,$5::time) r`, [B.studioId, who, DOW, open, close]);
const dayOff = (who: string, date: string) =>
  one(`select public.upsert_availability_override_locked($1,$2,$2,$3::date,false,null,null,null) r`, [B.studioId, who, date]);
const clearDayOff = (who: string, date: string) =>
  adminQuery(`delete from public.studio_availability_overrides where studio_id=$1 and practitioner_id=$2 and effective_date=$3`, [B.studioId, who, date]);
const staffBook = (target: string, date: string, hhmm: string) =>
  adminQuery(
    `select result, appointment_id from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
    [B.studioId, owner(), target, B.clientId, serviceId, at(date, hhmm), hash64()],
  ).then((r) => r.rows[0] as { result: string; appointment_id: string });
const shown = (date: string) =>
  adminQuery(
    `select to_char(c.starts_at at time zone 'UTC','HH24:MI') t
       from public.public_no_preference_slot_candidates($1,$2,array[$3::date],$4) c
      where c.local_date = $3::date order by 1`,
    [B.studioId, serviceId, date, DURATION],
  ).then((r) => r.rows.map((x) => x.t as string));
const ownTimes = (who: string, date: string) =>
  adminQuery(
    `select to_char(c at time zone 'UTC','HH24:MI') t
       from public.public_booking_slot_candidates_for_practitioner($1,$2::date,$3,$4) c`,
    [B.studioId, date, DURATION, who],
  ).then((r) => new Set(r.rows.map((x) => x.t as string)));
const resolverPick = (date: string, hhmm: string) =>
  adminQuery(
    `select public.resolve_public_any_available_practitioner($1,$2,$3::timestamptz,$3::timestamptz + make_interval(mins => $4)) r`,
    [B.studioId, serviceId, at(date, hhmm), DURATION],
  ).then((r) => r.rows[0].r as string | null);
const eligibleIds = () =>
  adminQuery(
    `select pr.id from public.practitioners pr
      where pr.studio_id = $1 and pr.active and pr.role in ('owner','practitioner')
        and (not exists (select 1 from public.service_practitioners sp where sp.service_id = $2)
             or exists (select 1 from public.service_practitioners sp where sp.service_id = $2 and sp.practitioner_id = pr.id))`,
    [B.studioId, serviceId],
  ).then((r) => new Set(r.rows.map((x) => x.id as string)));
async function accepted(date: string): Promise<string[]> {
  const ok: string[] = [];
  const eligible = await eligibleIds();
  const own = new Map<string, Set<string>>();
  for (const id of eligible) own.set(id, await ownTimes(id, date));
  for (let i = 0; i < 96; i++) {
    const hhmm = `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`;
    const pick = await resolverPick(date, hhmm);
    const r = await adminQuery(
      `select result, appointment_id, practitioner_id from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5)`,
      [B.studioId, B.clientId, serviceId, at(date, hhmm), hash64()],
    );
    if (r.rows[0].result === "created") {
      ok.push(hhmm);
      const assigned = r.rows[0].practitioner_id as string;
      expect(assigned, `${hhmm}: assigned the resolver's pick`).toBe(pick);
      expect(eligible.has(assigned), `${hhmm}: assigned an eligible practitioner`).toBe(true);
      expect(own.get(assigned)?.has(hhmm), `${hhmm}: assigned someone who can take the whole service then`).toBe(true);
      await adminQuery(`delete from public.appointments where id = $1`, [r.rows[0].appointment_id]);
    } else {
      expect(r.rows[0].result, `${hhmm}: a refusal is a slot refusal`).not.toBe("no_practitioner_available");
    }
  }
  return ok;
}
const studioRow = () =>
  adminQuery(
    `select id, timezone, default_appointment_duration_minutes, buffer_minutes, practitioner_capacity_enabled,
            practitioner_hours_enabled, public_booking_horizon_months from public.studios where id = $1`,
    [B.studioId],
  ).then((r) => r.rows[0] as PublicSlotStudio & Pick<Studio, "public_booking_horizon_months">);
const service = () => ({ id: serviceId, default_duration_minutes: DURATION });
const hhmm = (iso: string) => new Date(iso).toISOString().slice(11, 16);
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
async function expectParity(date: string): Promise<string[]> {
  const s = await shown(date);
  expect(s, `No preference ${date}: shown == accepted`).toEqual(await accepted(date));
  return s;
}
describe("HON-146 — No preference on a capacity-off studio", () => {
  it("switch ON: a time inside studio hours is offered only when an eligible practitioner can take the full service", async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await dayOff(owner(), DATE)).toBe("ok");
    expect(await ownHours(p1(), "12:00", "15:00")).toBe("ok");
    expect(await ownHours(p2(), "09:00", "11:00")).toBe("ok");
    const s = await expectParity(DATE);
    expect(s).toContain("09:00");
    expect(s).toContain("12:00");
    for (const t of ["11:00", "11:30", "15:00", "16:00", "16:30"]) expect(s, t).not.toContain(t);
    expect(s).not.toContain("10:45");
  });
  it("the booking goes to the practitioner who can take it, never the owner who is off (Sam, 5 Dec)", async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await dayOff(owner(), DATE)).toBe("ok");
    expect(await ownHours(p1(), "12:00", "15:00")).toBe("ok");
    expect(await ownHours(p2(), "09:00", "11:00")).toBe("ok");
    const book = async (hhmm: string) =>
      (
        await adminQuery(
          `select result, practitioner_id from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5)`,
          [B.studioId, B.clientId, serviceId, at(DATE, hhmm), hash64()],
        )
      ).rows[0] as { result: string; practitioner_id: string | null };
    expect(await shown(DATE)).toEqual(["09:00", "10:00", "12:00", "13:00", "14:00"]);
    expect(await book("09:00")).toEqual({ result: "created", practitioner_id: p2() });
    expect(await book("13:00")).toEqual({ result: "created", practitioner_id: p1() });
    expect(await book("16:00")).toEqual({ result: "time_unavailable", practitioner_id: null });
    const rows = await adminQuery(
      `select practitioner_id from public.appointments where studio_id = $1 and status <> 'cancelled' order by starts_at`,
      [B.studioId],
    );
    expect(rows.rows.map((r) => r.practitioner_id)).toEqual([p2(), p1()]);
  });
  it("the submit-time check lives in validate_public_booking_slot itself: it refuses a time nobody eligible can take", async () => {
    const validate = (hhmm: string) =>
      adminQuery(
        `select public.validate_public_booking_slot($1, null, $2, $3::timestamptz, $3::timestamptz + make_interval(mins => $4)) r`,
        [B.studioId, serviceId, at(DATE, hhmm), DURATION],
      ).then((r) => r.rows[0].r as string);
    expect(await setSwitch(true)).toBe("ok");
    expect(await validate("10:00")).toBe("ok");
    for (const who of [owner(), p1(), p2()]) expect(await dayOff(who, DATE)).toBe("ok");
    expect(await validate("10:00")).toBe("time_unavailable");
    await clearDayOff(p1(), DATE);
    expect(await validate("10:00")).toBe("ok");
    for (const who of [p1()]) expect(await dayOff(who, DATE)).toBe("ok");
    await adminQuery(`update public.studios set practitioner_capacity_enabled = true where id = $1`, [B.studioId]);
    expect(await validate("10:00")).toBe("ok");
  });
  it("two clients racing for the last eligible practitioner's time: one booking, the other refused, never two", async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await dayOff(owner(), DATE)).toBe("ok");
    expect(await dayOff(p2(), DATE)).toBe("ok");
    const second = randomUUID();
    await adminQuery(`insert into public.clients (id, studio_id, name) values ($1,$2,'SYNTH-race second client')`, [
      second,
      B.studioId,
    ]);
    const conn = async () => {
      const c = new Client({ connectionString: resolveLocalDbUrl() });
      await c.connect();
      return c;
    };
    const A = await conn();
    const C = await conn();
    try {
      const cPid = (await C.query<{ pid: number }>(`select pg_backend_pid() as pid`)).rows[0].pid;
      const SQL = `select result, practitioner_id from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5)`;
      await A.query("begin");
      const a = (await A.query(SQL, [B.studioId, B.clientId, serviceId, at(DATE, "10:00"), hash64()])).rows[0];
      expect(a).toEqual({ result: "created", practitioner_id: p1() });
      const cPromise = C.query(SQL, [B.studioId, second, serviceId, at(DATE, "10:15"), hash64()]);
      let blocked = false;
      for (const deadline = Date.now() + 6000; Date.now() < deadline && !blocked; ) {
        const w = await adminQuery(`select wait_event_type from pg_stat_activity where pid = $1`, [cPid]);
        blocked = w.rows[0]?.wait_event_type === "Lock";
        if (!blocked) await new Promise((res) => setTimeout(res, 100));
      }
      expect(blocked, "the second booking waits for the first").toBe(true);
      await A.query("commit");
      const c = (await cPromise).rows[0];
      expect(c).toEqual({ result: "time_unavailable", practitioner_id: null });
    } finally {
      await A.query("rollback").catch(() => undefined);
      await A.end();
      await C.end();
    }
    const live = await adminQuery(
      `select practitioner_id, client_id from public.appointments where studio_id = $1 and status <> 'cancelled'`,
      [B.studioId],
    );
    expect(live.rows).toEqual([{ practitioner_id: p1(), client_id: B.clientId }]);
  }, 30_000);
  it("switch ON: the time disappears when everyone eligible is off or booked, and returns when one is free", async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await shown(DATE)).toContain("10:00");
    expect(await dayOff(owner(), DATE)).toBe("ok");
    expect(await dayOff(p1(), DATE)).toBe("ok");
    expect(await shown(DATE)).toContain("10:00");
    expect(await dayOff(p2(), DATE)).toBe("ok");
    expect(await expectParity(DATE)).toEqual([]);
    await clearDayOff(p2(), DATE);
    expect(await expectParity(DATE)).toContain("10:00");
    const b = await staffBook(p2(), DATE, "10:00");
    expect(b.result).toBe("created");
    expect(await expectParity(DATE)).not.toContain("10:00");
    await adminQuery(`update public.appointments set status = 'cancelled' where id = $1`, [b.appointment_id]);
    expect(await expectParity(DATE)).toContain("10:00");
  });
  it("switch OFF: everyone eligible has the studio's hours, so No preference offers what it offered before", async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await ownHours(p1(), "12:00", "15:00")).toBe("ok");
    expect(await dayOff(p2(), DATE)).toBe("ok");
    expect(await setSwitch(false)).toBe("ok");
    const s = await expectParity(DATE);
    const before = await adminQuery(
      `select to_char(c at time zone 'UTC','HH24:MI') t from public.public_booking_slot_candidates($1,$2::date,$3) c order by 1`,
      [B.studioId, DATE, DURATION],
    ).then((r) => r.rows.map((x) => x.t as string));
    expect(s).toEqual(before);
    expect(s).toContain("09:00");
  });
  it("nobody eligible working: the service lists p1 and p2 only, both inactive; nothing is offered and the command refuses", async () => {
    await adminQuery(`delete from public.service_practitioners where service_id = $1 and practitioner_id = $2`, [serviceId, owner()]);
    await adminQuery(`update public.practitioners set active = false where id = any($1::uuid[])`, [[p1(), p2()]]);
    expect(await expectParity(DATE)).toEqual([]);
  });
  it("practitioner choice on or off gives the same No-preference times", async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await ownHours(p1(), "12:00", "15:00")).toBe("ok");
    await setChoice(false);
    const off = await expectParity(DATE);
    await setChoice(true);
    expect(await expectParity(DATE)).toEqual(off);
  });
  it("the new-client command applies the same rule", async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await ownHours(p1(), "12:00", "15:00")).toBe("ok");
    expect(await ownHours(p2(), "12:00", "15:00")).toBe("ok");
    const fn = await adminQuery(
      `select pg_get_function_identity_arguments(p.oid) a from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'create_public_appointment_for_new_client'`,
      [],
    );
    expect(fn.rows.length).toBeGreaterThan(0);
    const src = await adminQuery(
      `select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'create_public_appointment_for_new_client'`,
      [],
    );
    expect(src.rows.every((r) => /public\.create_public_appointment\(/.test(r.d as string))).toBe(true);
  });
  it("capacity ON studios are not changed by this rule", async () => {
    await adminQuery(
      `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = false where id = $1`,
      [B.studioId],
    );
    const before = await adminQuery(
      `select to_char(c at time zone 'UTC','HH24:MI') t from public.public_booking_slot_candidates($1,$2::date,$3) c order by 1`,
      [B.studioId, DATE, DURATION],
    ).then((r) => r.rows.map((x) => x.t as string));
    expect(await shown(DATE)).toEqual(before);
  });
  it("the new function is service_role only", async () => {
    const r = await adminQuery(
      `select has_function_privilege('anon', f, 'execute') a, has_function_privilege('authenticated', f, 'execute') u,
              has_function_privilege('service_role', f, 'execute') s
         from (select 'public.public_no_preference_slot_candidates(uuid, uuid, date[], integer)'::regprocedure f) x`,
      [],
    );
    expect(r.rows[0]).toEqual({ a: false, u: false, s: true });
  });
});
describe("HON-146 — every No-preference surface shows exactly what the command accepts", () => {
  beforeEach(async () => {
    expect(await setSwitch(true)).toBe("ok");
    expect(await dayOff(owner(), DATE)).toBe("ok");
    expect(await ownHours(p1(), "12:00", "15:00")).toBe("ok");
    expect(await ownHours(p2(), "09:00", "11:00")).toBe("ok");
  });
  it("the day list (book page and its recheck) and the range day list (portal rebook, invitations)", async () => {
    const accepted = await expectParity(DATE);
    expect(accepted).toContain("12:00");
    expect(accepted).not.toContain("16:00");
    const day = (await getPublicSlots(supabase, await studioRow(), DATE, service(), null)).map((x) => hhmm(x.start));
    expect(day, "getPublicSlots(No preference) == accepted").toEqual(accepted);
    const range = await loadPublicSlotsByDate(supabase, publicRangeContext(await studioRow(), service(), null), [DATE], new Date());
    expect(range.ok).toBe(true);
    if (!range.ok) return;
    expect(range.byDate.map((d) => d.date)).toEqual([DATE]);
    expect(range.byDate[0].slots.map((x) => hhmm(x.start)), "range(No preference) == accepted").toEqual(accepted);
  });
  it("Next available passes over an open studio day nobody eligible can take, to the next day someone can", async () => {
    expect(await dayOff(p1(), DATE)).toBe("ok");
    expect(await dayOff(p2(), DATE)).toBe("ok");
    expect(await expectParity(DATE)).toEqual([]);
    const next = addDays(DATE, 1);
    expect((await expectParity(next)).length).toBeGreaterThan(0);
    const dates = Array.from({ length: 10 }, (_, i) => addDays(DATE, i));
    const ctx = publicRangeContext(await studioRow(), service(), null);
    const found = await loadPublicSlotsByDate(supabase, ctx, dates, new Date(), { stopAfterFirstMatch: true });
    expect(found.ok && found.byDate.map((d) => d.date)).toEqual([next]);
    const engineOnly = await loadPublicSlotsByDate(supabase, { ...ctx, noPreferenceServiceId: null }, dates, new Date(), {
      stopAfterFirstMatch: true,
    });
    expect(engineOnly.ok && engineOnly.byDate.map((d) => d.date)).toEqual([DATE]);
  });
  it("a named practitioner is not narrowed by the No-preference rule", async () => {
    const named = await getPublicSlots(supabase, await studioRow(), DATE, service(), p1());
    expect(named.map((x) => hhmm(x.start)).every((t) => t >= "12:00" && t <= "14:30")).toBe(true);
    expect(publicRangeContext(await studioRow(), service(), p1()).noPreferenceServiceId).toBeNull();
  });
});
describe("HON-146 with 0470 holds: a No-preference hold and its confirmation follow the same rule", () => {
  const hold = (clientId: string, hhmm: string, svc = serviceId) =>
    adminQuery(`select result, hold_id from public.create_public_booking_hold($1,$2,$3,$4::timestamptz,null)`, [
      B.studioId,
      clientId,
      svc,
      at(DATE, hhmm),
    ]).then((r) => r.rows[0] as { result: string; hold_id: string | null });
  const confirm = (holdId: string, clientId: string) =>
    adminQuery(`select result, practitioner_id from public.confirm_public_booking_hold($1,$2,$3,null,null)`, [
      holdId,
      clientId,
      hash64(),
    ]).then((r) => r.rows[0] as { result: string; practitioner_id: string | null });
  beforeEach(async () => {
    await adminQuery(
      `update public.studios set booking_steps_v6_enabled = true, new_client_admission_mode = 'open',
              new_client_admission_mode_set_at = now() where id = $1`,
      [B.studioId],
    );
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, status, submitted_at, responses) values ($1,$2,'submitted', now(), '{}')`,
      [B.studioId, B.clientId],
    );
    expect(await setSwitch(true)).toBe("ok");
    expect(await dayOff(owner(), DATE)).toBe("ok");
    expect(await ownHours(p1(), "12:00", "15:00")).toBe("ok");
    expect(await ownHours(p2(), "09:00", "11:00")).toBe("ok");
  });
  it("a hold is created at exactly the times No preference offers, at every quarter hour", async () => {
    const offered = await shown(DATE);
    expect(offered).toEqual(["09:00", "10:00", "12:00", "13:00", "14:00"]);
    const held: string[] = [];
    for (let i = 0; i < 96; i++) {
      const hhmm = `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`;
      const r = await hold(B.clientId, hhmm);
      if (r.result === "created") held.push(hhmm);
      else expect(r.result, `${hhmm}: a refusal is a slot refusal`).not.toBe("no_practitioner_available");
    }
    expect(held, "hold == No preference").toEqual(offered);
    expect(held).not.toContain("16:00");
  }, 60_000);
  it("confirming a held No-preference time books the eligible practitioner who can take it, never the owner who is off", async () => {
    const morning = await hold(B.clientId, "09:00");
    expect(morning.result).toBe("created");
    expect(await confirm(morning.hold_id!, B.clientId)).toEqual({ result: "created", practitioner_id: p2() });
    const afternoon = await hold(B.clientId, "13:00");
    expect(afternoon.result).toBe("created");
    expect(await confirm(afternoon.hold_id!, B.clientId)).toEqual({ result: "created", practitioner_id: p1() });
    const stamped = await adminQuery(
      `select pr.id from public.practitioners pr join public.appointments a on a.practitioner_id = pr.id
        where a.studio_id = $1 and pr.last_public_assignment_at = a.created_at order by a.starts_at`,
      [B.studioId],
    );
    expect(stamped.rows.map((r) => r.id)).toEqual([p2(), p1()]);
  });
  it("a confirmation re-checks under the lock: if the only eligible practitioner was booked meanwhile, it is refused, not given to the owner", async () => {
    expect(await dayOff(p2(), DATE)).toBe("ok");
    const held = await hold(B.clientId, "13:00");
    expect(held.result).toBe("created");
    expect((await staffBook(p1(), DATE, "13:00")).result).toBe("created");
    expect(await confirm(held.hold_id!, B.clientId)).toEqual({ result: "time_unavailable", practitioner_id: null });
    const live = await adminQuery(
      `select practitioner_id from public.appointments where studio_id = $1 and status <> 'cancelled'`,
      [B.studioId],
    );
    expect(live.rows).toEqual([{ practitioner_id: p1() }]);
  });
  it("another studio's service: the hold refuses it and No preference offers nothing for it", async () => {
    const A = await seedSynthStudioA();
    try {
      const foreign = (
        await adminQuery(
          `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
           values ($1,$2,'Foreign',$3,0,true) returning id`,
          [randomUUID(), A.studioId, DURATION],
        )
      ).rows[0].id as string;
      await adminQuery(`insert into public.service_practitioners (studio_id, service_id, practitioner_id) values ($1,$2,$3)`, [
        A.studioId,
        foreign,
        A.practitioners[0].practitionerId,
      ]);
      expect((await hold(B.clientId, "13:00", foreign)).result).toBe("invalid_service");
      const rows = await adminQuery(
        `select count(*)::int n from public.public_no_preference_slot_candidates($1,$2,array[$3::date],$4)`,
        [B.studioId, foreign, DATE, DURATION],
      );
      expect(rows.rows[0].n).toBe(0);
    } finally {
      await dropSynthStudio(A);
    }
  });
});
