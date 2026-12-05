import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminQuery, closePool } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
import { getPublicSlots, publicRangeContext, publicSlotEngineStudio, type PublicSlotStudio } from "@/lib/booking/public-slots";
import { loadSlotsForAuthorizedDates } from "@/lib/booking/public-slot-range";
import { getAvailableSlots } from "@/lib/booking/slots";
import { countOpenWeeklyDays, readOpenStudioWideWeeklyDays } from "@/lib/booking/public-readiness";
import { isPubliclyBookable } from "@/lib/booking/readiness";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "../../e2e/helpers/local-env";

// HON-48 (Sam, 5 Dec): what the public booking page SHOWS must be what the
// booking command ACCEPTS, for a named practitioner and for No preference.
//
// "Shown" is getPublicSlots, the one function the page's day list, "Next
// available" context and the advisory recheck before submit are built from.
// "Accepted" is the validator the booking command calls for that choice:
//   - a named practitioner: validate_public_booking_slot_v2 (0222, via 0416's v2 commands);
//   - No preference: the legacy validate_public_booking_slot (0170) with the sole
//     active owner, exactly as create_public_appointment derives it.
// Both are compared at EVERY quarter hour of the day, so a time that is shown
// but refused, or accepted but hidden, fails by name.

// PostgREST client, not supabase-js (see public-booking-slot-parity.db.test.ts).
const supabase = new PostgrestClient(`${E2E_SUPABASE_URL}/rest/v1`, {
  headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}` },
}) as unknown as SupabaseClient;

let B: SynthStudio;
let serviceId: string;
const owner = () => B.practitioners[0].practitionerId;
const p1 = () => B.practitioners[1].practitionerId;
const p2 = () => B.practitioners[2].practitionerId;
const DATE = "2031-09-15"; // a Monday
const DAY_OFF = "2031-09-16"; // p1's personal day off
const DOW = 1;
const DURATION = 30;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const QUARTERS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set timezone = 'UTC', buffer_minutes = 0, public_practitioner_choice_enabled = true where id = $1`,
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

const setCapacity = (on: boolean) =>
  adminQuery(
    `update public.studios set practitioner_capacity_enabled = $2, practitioner_capacity_booking_enabled = $2 where id = $1`,
    [B.studioId, on],
  );

/** p1's own Monday 12:00-15:00 and a personal day off. Scoped rows need capacity on to be written. */
async function p1OwnHoursAndDayOff() {
  await setCapacity(true);
  await adminQuery(
    `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     values (gen_random_uuid(),$1,$2,$3,true,'12:00','15:00')`,
    [B.studioId, p1(), DOW],
  );
  await adminQuery(
    `insert into public.studio_availability_overrides (id, studio_id, practitioner_id, effective_date, is_open, open_time, close_time)
     values (gen_random_uuid(),$1,$2,$3,false,null,null)`,
    [B.studioId, p1(), DAY_OFF],
  );
}

const book = (target: string, date: string, hhmm: string) =>
  adminQuery(
    `select result from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
    [B.studioId, owner(), target, B.clientId, serviceId, `${date}T${hhmm}:00.000Z`, hash64()],
  ).then((r) => r.rows[0].result as string);

function studio(capacity: boolean, hoursSwitch = false): PublicSlotStudio {
  return {
    id: B.studioId,
    timezone: "UTC",
    default_appointment_duration_minutes: DURATION,
    buffer_minutes: 0,
    practitioner_capacity_enabled: capacity,
    practitioner_hours_enabled: hoursSwitch,
  };
}

const setSwitch = (on: boolean) =>
  adminQuery(`update public.studios set practitioner_hours_enabled = $2 where id = $1`, [B.studioId, on]);

const hhmm = (iso: string) => new Date(iso).toISOString().slice(11, 16);

/** Shown and accepted times (UTC HH:MM) for one choice on one date. */
async function shownAndAccepted(practitionerId: string | null, date: string, capacity: boolean, hoursSwitch = false) {
  const shown = (await getPublicSlots(supabase, studio(capacity, hoursSwitch), date, { id: serviceId, default_duration_minutes: DURATION }, practitionerId)).map((s) => hhmm(s.start));
  const validator = practitionerId
    ? `public.validate_public_booking_slot_v2($1,$2,$3,t,t + make_interval(mins => $4))`
    : `public.validate_public_booking_slot($1,$2,$3,t,t + make_interval(mins => $4))`;
  const r = await adminQuery(
    `select to_char(t at time zone 'UTC','HH24:MI') hm, ${validator} res
       from (select ($5::date::timestamp + g * interval '15 minutes') at time zone 'UTC' t from generate_series(0,95) g) x`,
    [B.studioId, practitionerId ?? owner(), serviceId, DURATION, date],
  );
  const accepted = r.rows.filter((x) => x.res === "ok").map((x) => x.hm as string);
  expect(r.rows).toHaveLength(QUARTERS.length);
  return { shown: [...shown].sort(), accepted: accepted.sort() };
}

async function expectParity(practitionerId: string | null, date: string, capacity: boolean, hoursSwitch = false): Promise<string[]> {
  const { shown, accepted } = await shownAndAccepted(practitionerId, date, capacity, hoursSwitch);
  expect(shown, `${practitionerId ? "named" : "No preference"} ${date}: shown == accepted`).toEqual(accepted);
  return shown;
}

describe("HON-48 — the public booking page shows exactly what the command accepts", () => {
  it("capacity OFF: a named practitioner gets the studio's hours; saved personal hours and days off stay dormant", async () => {
    await p1OwnHoursAndDayOff();
    await setCapacity(false);
    expect(await book(owner(), DATE, "10:00")).toBe("created");

    const named = await expectParity(p1(), DATE, false);
    expect(named).toContain("09:00"); // studio hours, not p1's 12:00 start
    expect(named).toContain("16:00"); // the last offered time of the studio's 09:00-17:00
    expect(named).not.toContain("10:00"); // bookings are studio-wide with capacity off
    expect(named).not.toContain("17:00");

    const dayOff = await expectParity(p1(), DAY_OFF, false);
    expect(dayOff).toContain("09:00"); // the saved day off is not in force

    const any = await expectParity(null, DATE, false);
    expect(any).toEqual(named); // No preference: the studio's times
  });

  it("capacity ON: a named practitioner gets their own hours and day off; a time inside studio hours is not shown when it is outside theirs", async () => {
    await p1OwnHoursAndDayOff();
    expect(await book(p1(), DATE, "13:00")).toBe("created");

    const named = await expectParity(p1(), DATE, true);
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((t) => t >= "12:00" && t <= "14:30")).toBe(true);
    expect(named).not.toContain("09:00");
    expect(named).not.toContain("13:00");

    expect(await expectParity(p1(), DAY_OFF, true)).toEqual([]);

    const colleague = await expectParity(p2(), DATE, true);
    expect(colleague).toContain("09:00");

    // No preference offers a time only when an eligible practitioner can take it
    // (HON-146, 0421); p2 works the studio's hours here, so 09:00 stays.
    const any = await expectParity(null, DATE, true);
    expect(any).toContain("09:00");
  });

  it("capacity OFF, individual hours ON (0417): a named practitioner gets their own hours and day off; bookings stay studio-wide", async () => {
    await p1OwnHoursAndDayOff();
    await setCapacity(false);
    await setSwitch(true);
    expect(await book(owner(), DATE, "13:00")).toBe("created"); // the owner's booking blocks everyone without capacity

    const named = await expectParity(p1(), DATE, false, true);
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((t) => t >= "12:00" && t <= "14:30")).toBe(true);
    expect(named).not.toContain("09:00"); // inside studio hours, outside p1's
    expect(named).not.toContain("13:00");

    expect(await expectParity(p1(), DAY_OFF, false, true)).toEqual([]);

    const colleague = await expectParity(p2(), DATE, false, true); // no own rows: the studio's hours
    expect(colleague).toContain("09:00");
    expect(colleague).not.toContain("13:00");

    // No preference stays studio-wide (HON-146 changes it).
    const any = await expectParity(null, DATE, false, true);
    expect(any).toContain("09:00");

    // "Next available" walks the same context: p1's day off has nothing, and
    // the working day offers exactly the day list's times.
    const range = await loadSlotsForAuthorizedDates(
      supabase,
      publicRangeContext({ ...studio(false, true), public_booking_horizon_months: 12 }, { id: serviceId, default_duration_minutes: DURATION }, p1()),
      [DATE, DAY_OFF],
      new Date(),
    );
    expect(range.ok).toBe(true);
    if (!range.ok) return;
    const byDate = new Map(range.byDate.map((d) => [d.date, d.slots.map((x) => hhmm(x.start)).sort()]));
    expect(byDate.get(DATE)).toEqual(named);
    expect(byDate.get(DAY_OFF) ?? []).toEqual([]);

    // Turning the switch off again: the studio's hours, the day off dormant.
    await setSwitch(false);
    expect(await expectParity(p1(), DATE, false, false)).toContain("09:00");
    expect(await expectParity(p1(), DAY_OFF, false, false)).toContain("09:00");
  });

  // Codex P2 on #1977. Capacity OFF, individual hours ON, every STUDIO-WIDE weekly day closed, but p1's own
  // Monday open. The slot engine and validate_public_booking_slot_v2 both offer p1's own hours, yet both booking
  // commands refuse the whole studio first: no open studio-wide weekly day is `public_booking_unavailable`
  // (0170, 0416). So what the page SHOWS is gated by the public readiness read every surface applies first
  // (lib/booking/public-readiness.ts), and that read counts studio-wide days only: nothing is offered.
  it("no open studio-wide weekly day: the readiness gate offers nothing, because the command refuses every time", async () => {
    // A Monday inside the public booking horizon, so the control below can really book.
    const now = new Date();
    const MON = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 7 + ((8 - now.getUTCDay()) % 7)))
      .toISOString()
      .slice(0, 10);
    await p1OwnHoursAndDayOff();
    await setCapacity(false);
    await setSwitch(true);
    await adminQuery(
      `update public.studio_availability_default set is_open = false where studio_id = $1 and practitioner_id is null`,
      [B.studioId],
    );
    const bookV2 = (hm: string) =>
      adminQuery(
        `select result from public.create_public_appointment_v2($1,$2,$3,$4::timestamptz,$5,null,null,$6)`,
        [B.studioId, B.clientId, serviceId, `${MON}T${hm}:00.000Z`, hash64(), p1()],
      ).then((r) => r.rows[0].result as string);
    const publiclyBookable = async () => {
      const days = await readOpenStudioWideWeeklyDays(supabase, B.studioId);
      expect(days.error).toBeNull();
      return isPubliclyBookable({ activeServicesCount: 1, openAvailabilityDaysCount: countOpenWeeklyDays(days.data) });
    };

    // On their own, the engine and the validator would offer p1's own Monday...
    const { shown: engine, accepted: validator } = await shownAndAccepted(p1(), MON, false, true);
    expect(engine[0]).toBe("12:00");
    expect(engine.every((t) => t >= "12:00" && t <= "14:30")).toBe(true);
    expect(validator).toEqual(engine);
    // ...but the command refuses every one of those times, for the whole studio.
    for (const hm of engine) expect(await bookV2(hm), hm).toBe("public_booking_unavailable");
    // So the gate in front of the page, the day list, "Next available" and submit says: not bookable.
    expect(await publiclyBookable()).toBe(false);

    // Control: open ONE studio-wide day (a Tuesday) and the same Monday time books with p1.
    await adminQuery(
      `update public.studio_availability_default set is_open = true, open_time = '09:00', close_time = '17:00'
        where studio_id = $1 and practitioner_id is null and day_of_week = 2`,
      [B.studioId],
    );
    expect(await publiclyBookable()).toBe(true);
    expect(await bookV2("12:00")).toBe("created");
  });

  it("public reschedule of a named practitioner's booking: shown == accepted, with individual hours on and off", async () => {
    // The reschedule page reads getAvailableSlots with the studio row (switch
    // included), the original booking excluded, and the booking's practitioner;
    // the command validates with validate_public_reschedule_slot.
    await p1OwnHoursAndDayOff();
    await setCapacity(false);
    await setSwitch(true);
    const made = await adminQuery(
      `select result, appointment_id from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
      [B.studioId, owner(), p1(), B.clientId, serviceId, `${DATE}T12:00:00.000Z`, hash64()],
    );
    expect(made.rows[0].result).toBe("created");
    const apptId = made.rows[0].appointment_id as string;

    const reschedule = async (date: string, hoursSwitch: boolean) => {
      const shown = (
        await getAvailableSlots(supabase, publicSlotEngineStudio(studio(false, hoursSwitch)), date, DURATION, { sourceKind: "appointment", sourceId: apptId }, p1())
      ).map((x) => hhmm(x.start)).sort();
      const r = await adminQuery(
        `select to_char(t at time zone 'UTC','HH24:MI') hm, public.validate_public_reschedule_slot($1,$2,$3,t,t + make_interval(mins => $4),$6) res
           from (select ($5::date::timestamp + g * interval '15 minutes') at time zone 'UTC' t from generate_series(0,95) g) x`,
        [B.studioId, p1(), serviceId, DURATION, date, apptId],
      );
      const accepted = r.rows.filter((x) => x.res === "ok").map((x) => x.hm as string).sort();
      expect(shown, `reschedule ${date} switch=${hoursSwitch}: shown == accepted`).toEqual(accepted);
      return shown;
    };

    const on = await reschedule(DATE, true);
    expect(on).toContain("12:00"); // its own slot, freed by the exclusion
    expect(on.every((t) => t >= "12:00" && t <= "14:30")).toBe(true);
    expect(await reschedule(DAY_OFF, true)).toEqual([]);

    await setSwitch(false);
    const off = await reschedule(DATE, false);
    expect(off).toContain("09:00");
    expect(await reschedule(DAY_OFF, false)).toContain("09:00");
  });

  it("an ineligible named practitioner is refused by the command and offered nothing by the action's gate", async () => {
    // Every active practitioner is eligible by default (0134 trigger); the owner restricts by removing rows.
    await adminQuery(`delete from public.service_practitioners where service_id = $1 and practitioner_id <> $2`, [serviceId, p2()]);
    const r = await adminQuery(
      `select public.validate_public_booking_slot_v2($1,$2,$3,$4::timestamptz,$5::timestamptz) r`,
      [B.studioId, p1(), serviceId, `${DATE}T09:00:00.000Z`, `${DATE}T09:30:00.000Z`],
    );
    expect(r.rows[0].r).toBe("not_eligible");
    const offered = await adminQuery(
      `select practitioner_id from public.public_booking_practitioner_options_for_service($1,$2)`,
      [B.studioId, serviceId],
    );
    expect(offered.rows.map((x) => x.practitioner_id)).toEqual([p2()]);
  });
});
