import { randomUUID } from "node:crypto";
import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "../../e2e/helpers/local-env";
import { anyAvailableUnionServiceId, loadPublicSlotsByDate } from "@/lib/booking/public-slot-range";
import { getPublicSlots } from "@/lib/booking/public-slots";
import type { Studio } from "@/lib/types/database";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

const supabase = new PostgrestClient(`${E2E_SUPABASE_URL}/rest/v1`, {
  headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}` },
}) as unknown as SupabaseClient;

const DURATION = 30;
const MONDAY = 1;
const QUARTERS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);
let B: SynthStudio;
let serviceId: string;
let second: string;
let DATE: string;
const owner = () => B.practitioners[0].practitionerId;
const p1 = () => B.practitioners[1].practitionerId;
const p2 = () => B.practitioners[2].practitionerId;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const at = (hhmm: string) => `${DATE}T${hhmm}:00.000Z`;
const hhmm = (iso: string) => new Date(iso).toISOString().slice(11, 16);
type Booked = { result: string; practitioner_id: string | null };

beforeAll(async () => {
  DATE = (await adminQuery(`select (current_date + ((8 - extract(dow from current_date)::int) % 7) + 14)::text d`)).rows[0].d as string;
});
beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set timezone = 'UTC', buffer_minutes = 0, public_booking_horizon_months = 3, booking_steps_v6_enabled = true where id = $1`,
    [B.studioId],
  );
  serviceId = (await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Consult',$3,0,true) returning id`,
    [randomUUID(), B.studioId, DURATION],
  )).rows[0].id as string;
  await seedStudioWideOpenAllWeek(B.studioId, "09:00", "17:00");
  second = (await adminQuery(`insert into public.clients (studio_id, name) values ($1,'Synthetic second client') returning id`, [B.studioId])).rows[0].id as string;
  for (const client of [B.clientId, second]) {
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, status, submitted_at, responses) values ($1,$2,'submitted', now(), '{}')`,
      [B.studioId, client],
    );
  }
});
afterEach(async () => {
  if (B) await adminQuery(`delete from public.client_clinical_notes where studio_id = $1`, [B.studioId]);
  if (B) await dropSynthStudio(B);
});
afterAll(closePool);

const setHours = (on: boolean) => adminQuery(`update public.studios set practitioner_hours_enabled = $2 where id = $1`, [B.studioId, on]);
const setChoice = (on: boolean) => adminQuery(`update public.studios set public_practitioner_choice_enabled = $2 where id = $1`, [B.studioId, on]);
const ownHours = (who: string, open: string, close: string) =>
  adminQuery(`select public.upsert_availability_day_locked($1,$2,$2,$3,true,$4::time,$5::time)`, [B.studioId, who, MONDAY, open, close]);
const dayOff = (who: string) =>
  adminQuery(`select public.upsert_availability_override_locked($1,$2,$2,$3::date,false,null,null,null)`, [B.studioId, who, DATE]);
const staffBook = (who: string, time: string) =>
  adminQuery(
    `select result from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
    [B.studioId, owner(), who, B.clientId, serviceId, at(time), hash64()],
  ).then((r) => r.rows[0].result as string);

type Query = (sql: string, args: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
const direct = (time: string, client = B.clientId, q: Query = adminQuery as never) =>
  q(`select result, practitioner_id from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5)`, [
    B.studioId, client, serviceId, at(time), hash64(),
  ]).then((r) => r.rows[0] as Booked);
const hold = (time: string, client = B.clientId, practitioner: string | null = null) =>
  adminQuery(`select result, hold_id from public.create_public_booking_hold($1,$2,$3,$4::timestamptz,$5)`, [
    B.studioId, client, serviceId, at(time), practitioner,
  ]).then((r) => r.rows[0] as { result: string; hold_id: string | null });
const confirm = (holdId: string, client = B.clientId, q: Query = adminQuery as never) =>
  q(`select result, practitioner_id from public.confirm_public_booking_hold($1,$2,$3,null,null)`, [holdId, client, hash64()]).then((r) => r.rows[0] as Booked);

const live = () =>
  adminQuery(
    `select practitioner_id, to_char(starts_at at time zone 'UTC','HH24:MI') t from public.appointments where studio_id = $1 and status <> 'cancelled' order by starts_at`,
    [B.studioId],
  ).then((r) => r.rows as { practitioner_id: string | null; t: string }[]);
const studioTimes = () =>
  adminQuery(`select to_char(c at time zone 'UTC','HH24:MI') t from public.public_booking_slot_candidates($1,$2::date,$3) c order by 1`, [
    B.studioId, DATE, DURATION,
  ]).then((r) => r.rows.map((x) => x.t as string));

async function acceptedDirect(): Promise<string[]> {
  const ok: string[] = [];
  for (const time of QUARTERS) {
    if ((await direct(time)).result !== "created") continue;
    ok.push(time);
    await adminQuery(`delete from public.appointments where studio_id = $1`, [B.studioId]);
  }
  return ok;
}
async function acceptedHolds(): Promise<string[]> {
  const ok: string[] = [];
  for (const time of QUARTERS) if ((await hold(time)).result === "created") ok.push(time);
  await adminQuery(`update public.public_booking_holds set released_at = now() where studio_id = $1`, [B.studioId]);
  return ok;
}
const studioRow = () =>
  adminQuery(`select * from public.studios where id = $1`, [B.studioId]).then((r) => r.rows[0] as Studio);
async function shownDirect(): Promise<string[]> {
  return (await getPublicSlots(supabase, await studioRow(), DATE, { id: serviceId, default_duration_minutes: DURATION })).map((s) => hhmm(s.start));
}
async function shownInSteps(): Promise<string[]> {
  const studio = await studioRow();
  const range = await loadPublicSlotsByDate(supabase as never, {
    studioId: studio.id,
    timezone: studio.timezone,
    publicBookingHorizonMonths: studio.public_booking_horizon_months,
    bufferMinutes: studio.buffer_minutes,
    serviceDurationMinutes: DURATION,
    practitionerCapacityEnabled: studio.practitioner_capacity_enabled === true,
    practitionerHoursEnabled: studio.practitioner_hours_enabled === true,
    practitionerChoiceEnabled: studio.public_practitioner_choice_enabled === true,
    practitionerId: null,
    anyAvailableServiceId: anyAvailableUnionServiceId(studio, serviceId),
  }, [DATE]);
  if (!range.ok) throw new Error(range.error);
  return range.byDate.flatMap((d) => d.slots.map((s) => hhmm(s.start)));
}

describe("HON-146: a studio that switched nothing on is unchanged", () => {
  it("offers the studio's times, books the sole owner, and records no rotation", async () => {
    await setHours(true);
    await ownHours(p1(), "12:00", "15:00");
    await dayOff(owner());
    await setHours(false);
    const before = await studioTimes();
    expect(before).toContain("09:00");
    expect(await acceptedDirect()).toEqual(before);
    expect(await acceptedHolds()).toEqual(before);
    expect(await shownDirect()).toEqual(before);
    expect(await shownInSteps()).toEqual(before);
    expect(await direct("09:00")).toEqual({ result: "created", practitioner_id: owner() });
    const held = await hold("10:00");
    expect(await confirm(held.hold_id!)).toEqual({ result: "created", practitioner_id: owner() });
    const stamped = await adminQuery(`select 1 from public.practitioners where studio_id = $1 and last_public_assignment_at is not null`, [B.studioId]);
    expect(stamped.rows).toEqual([]);
  }, 120_000);

  it("still refuses when the owner does not offer the service, on both paths", async () => {
    await adminQuery(`delete from public.service_practitioners where service_id = $1 and practitioner_id = $2`, [serviceId, owner()]);
    expect((await direct("10:00")).result).toBe("not_eligible");
    expect((await hold("10:00")).result).toBe("not_eligible");
    expect(await live()).toEqual([]);
  });
});

describe("HON-146: with individual hours on, only someone who can take the whole visit is offered and booked", () => {
  beforeEach(async () => {
    await setHours(true);
    await dayOff(owner());
    await ownHours(p1(), "12:00", "15:00");
    await ownHours(p2(), "08:00", "11:00");
  });

  it("every surface shows exactly the times the commands accept, at every quarter hour", async () => {
    const expected = ["08:00", "09:00", "10:00", "12:00", "13:00", "14:00"];
    expect(await acceptedDirect()).toEqual(expected);
    expect(await acceptedHolds()).toEqual(expected);
    expect(await shownDirect()).toEqual(expected);
    expect(await shownInSteps()).toEqual(expected);
  }, 120_000);

  it("a visit longer than anyone's remaining time is neither offered nor booked", async () => {
    await adminQuery(`update public.services set default_duration_minutes = 200 where id = $1`, [serviceId]);
    expect((await direct("08:00")).result).toBe("time_unavailable");
    expect((await hold("12:00")).result).toBe("no_practitioner_available");
    expect(await live()).toEqual([]);
  });

  it("books whoever can take it, never the owner who is off, and records the rotation", async () => {
    expect(await direct("09:00")).toEqual({ result: "created", practitioner_id: p2() });
    const held = await hold("13:00");
    expect(await confirm(held.hold_id!)).toEqual({ result: "created", practitioner_id: p1() });
    expect(await direct("16:00")).toEqual({ result: "time_unavailable", practitioner_id: null });
    const stamped = await adminQuery(
      `select pr.id from public.practitioners pr join public.appointments a on a.practitioner_id = pr.id
        where a.studio_id = $1 and pr.last_public_assignment_at = a.created_at order by a.starts_at`,
      [B.studioId],
    );
    expect(stamped.rows.map((r) => r.id)).toEqual([p2(), p1()]);
  });

  it("a practitioner who does not offer the service is never the reason a time is offered", async () => {
    await adminQuery(`delete from public.service_practitioners where service_id = $1 and practitioner_id = $2`, [serviceId, p2()]);
    expect(await shownInSteps()).toEqual(["12:00", "13:00", "14:00"]);
    expect((await hold("09:00")).result).toBe("no_practitioner_available");
  });

  it("confirming checks again: hours changed or the time taken since the hold means a refusal, not the owner", async () => {
    const held = await hold("13:00");
    expect(held.result).toBe("created");
    expect(await staffBook(p1(), "13:00")).toBe("created");
    expect(await confirm(held.hold_id!)).toEqual({ result: "no_practitioner_available", practitioner_id: null });
    const other = await hold("09:00", second);
    await dayOff(p2());
    expect((await confirm(other.hold_id!, second)).result).toBe("no_practitioner_available");
    expect(await live()).toEqual([{ practitioner_id: p1(), t: "13:00" }]);
  });
});

describe("HON-146: with practitioner choice on and shared hours", () => {
  it("the booking steps assign an eligible practitioner; pages that show no choice keep the owner", async () => {
    await setChoice(true);
    const before = await studioTimes();
    expect(await shownInSteps()).toEqual(before);
    expect(await shownDirect()).toEqual(before);
    await adminQuery(`delete from public.service_practitioners where service_id = $1 and practitioner_id = $2`, [serviceId, p1()]);
    const first = await hold("09:00");
    const one = await confirm(first.hold_id!);
    const next = await hold("10:00", second);
    const two = await confirm(next.hold_id!, second);
    expect([one.result, two.result]).toEqual(["created", "created"]);
    expect([one.practitioner_id, two.practitioner_id].sort()).toEqual([owner(), p2()].sort());
    expect(await direct("11:00")).toEqual({ result: "created", practitioner_id: owner() });
  });
});

describe("HON-146: two clients take the last time at once", () => {
  async function race(run: (time: string, client: string, q: Query) => Promise<Booked>, times: [string, string]) {
    const open = async () => {
      const c = new Client({ connectionString: resolveLocalDbUrl() });
      await c.connect();
      await c.query("set statement_timeout = '15s'");
      return c;
    };
    const a = await open();
    const b = await open();
    try {
      const pid = (await b.query<{ pid: number }>(`select pg_backend_pid() as pid`)).rows[0]!.pid;
      await a.query("begin");
      const first = await run(times[0], B.clientId, (sql, args) => a.query(sql, args));
      const waiting = run(times[1], second, (sql, args) => b.query(sql, args));
      let blocked = false;
      for (const deadline = Date.now() + 6000; Date.now() < deadline && !blocked; ) {
        blocked = (await adminQuery(`select wait_event_type w from pg_stat_activity where pid = $1`, [pid])).rows[0]?.w === "Lock";
        if (!blocked) await new Promise((r) => setTimeout(r, 100));
      }
      expect(blocked, "the second client waits for the first").toBe(true);
      await a.query("commit");
      return [first, await waiting] as const;
    } finally {
      await a.query("rollback").catch(() => undefined);
      await a.end();
      await b.end();
    }
  }

  beforeEach(async () => {
    await setHours(true);
    await setChoice(true);
    await dayOff(owner());
    await dayOff(p2());
    await ownHours(p1(), "13:00", "14:00");
  });

  it("without a hold: one is booked and the other refused", async () => {
    const [first, late] = await race((time, client, q) => direct(time, client, q), ["13:00", "13:00"]);
    expect(first).toEqual({ result: "created", practitioner_id: p1() });
    expect(late).toEqual({ result: "time_unavailable", practitioner_id: null });
    expect(await live()).toEqual([{ practitioner_id: p1(), t: "13:00" }]);
  }, 30_000);

  it("at confirm: a held time loses to a booking made first, and is never booked twice", async () => {
    const held = await hold("13:00", second);
    const [first, late] = await race(
      (time, client, q) => (client === second ? confirm(held.hold_id!, second, q) : direct(time, client, q)),
      ["13:00", "13:00"],
    );
    expect(first).toEqual({ result: "created", practitioner_id: p1() });
    expect(late).toEqual({ result: "no_practitioner_available", practitioner_id: null });
    expect(await live()).toEqual([{ practitioner_id: p1(), t: "13:00" }]);
  }, 30_000);

  it("a second client cannot hold the time someone else is holding, by name or as Any available", async () => {
    expect((await hold("13:00")).result).toBe("created");
    expect((await hold("13:00", second)).result).toBe("slot_held");
    expect((await hold("13:00", second, p1())).result).toBe("slot_held");
  });
});
