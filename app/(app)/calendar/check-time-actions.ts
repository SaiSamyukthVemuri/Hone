"use server";

import { loadSlotsForAuthorizedDates } from "@/lib/booking/public-slot-range";
import { evaluateAvailableSlots, filterFutureSlots, INTERNAL_SLOT_PACKING, isFutureStart, type Slot } from "@/lib/booking/slots";
import { addDays, formatClockLabel, localDateString, localTimeString, resolveTimeFormat, utcInstantFromLocal } from "@/lib/booking/tz";
import { isRealLocalDate } from "@/lib/business-analytics/period";
import { explainRefusal, ownerMayOverride, type CheckRefusal, type RefusalReason } from "@/lib/calendar/start-refusal-copy";
import { safeLog } from "@/lib/logging/safe-log";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type { CalendarOpening } from "./find-time-actions";

const DAYS_BACK = 7;
const DAYS_AHEAD = 28;

export type CheckedTime =
  | { ok: true; bookable: true; opening: CalendarOpening }
  | {
      ok: true;
      bookable: false;
      reasons: RefusalReason[];
      ownerMayOverride: boolean;
      nearest: CalendarOpening | null;
      searchedThrough: string | null;
    }
  | { ok: false; error: string };

function nearestSlot(slots: ReadonlyArray<Slot>, toMs: number): Slot | null {
  const distance = (slot: Slot) => Math.abs(Date.parse(slot.start) - toMs);
  return slots.reduce<Slot | null>((best, slot) => (!best || distance(slot) <= distance(best) ? slot : best), null);
}

function readFailure(stage: string): CheckedTime {
  safeLog.error(`calendar_check_time_read_failed:${stage}`);
  return { ok: false, error: "Could not check this time. Please try again." };
}

export async function checkCalendarTimeAction(params: {
  serviceId: string;
  practitionerId: string;
  date: string;
  localTime: string;
}): Promise<CheckedTime> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false, error: "Your calendar access is inactive." };
  if (!params || typeof params.serviceId !== "string" || !params.serviceId) return { ok: false, error: "Choose a service." };
  if (typeof params.practitionerId !== "string" || !params.practitionerId) return { ok: false, error: "Choose a practitioner." };
  if (practitioner.role !== "owner" && params.practitionerId !== practitioner.id) {
    return { ok: false, error: "You can only check your own times." };
  }
  if (!isRealLocalDate(params.date)) return { ok: false, error: "Choose a valid date." };
  if (typeof params.localTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(params.localTime)) return { ok: false, error: "Choose a valid time." };

  const tz = studio.timezone;
  const timeFormat = resolveTimeFormat(studio);
  const start = utcInstantFromLocal(params.date, params.localTime, tz);
  if (localTimeString(start, tz) !== params.localTime) {
    return { ok: false, error: `The clocks change that day, so ${formatClockLabel(params.localTime, timeFormat)} does not exist. Choose another time.` };
  }

  const supabase = await createClient();
  const capacityOn = studio.practitioner_capacity_enabled === true;
  const [service, target, assigned] = await Promise.all([
    supabase.from("services").select("name, default_duration_minutes")
      .eq("studio_id", studio.id).eq("id", params.serviceId).eq("active", true).maybeSingle(),
    supabase.from("practitioners").select("id, display_name")
      .eq("studio_id", studio.id).eq("id", params.practitionerId).eq("active", true).maybeSingle(),
    capacityOn
      ? supabase.from("service_practitioners").select("practitioner_id")
        .eq("studio_id", studio.id).eq("service_id", params.serviceId).eq("practitioner_id", params.practitionerId).maybeSingle()
      : null,
  ]);
  if (service.error || target.error || assigned?.error) return readFailure("service_or_practitioner");
  if (!service.data) return { ok: false, error: "That service is no longer available." };
  if (!target.data) return { ok: false, error: "That practitioner is no longer available." };

  const { name: serviceName, default_duration_minutes: durationMinutes } = service.data;
  const { id: practitionerId, display_name: practitionerName } = target.data;
  const now = new Date();
  const opening = (slot: Slot): CalendarOpening => ({
    date: localDateString(new Date(slot.start), tz),
    localTime: localTimeString(new Date(slot.start), tz),
    start: slot.start,
    end: slot.end,
    practitionerId,
    practitionerName,
    serviceId: params.serviceId,
  });
  const refused = (refusals: CheckRefusal[], nearest: Slot | null, searchedThrough: string | null): CheckedTime => ({
    ok: true,
    bookable: false,
    reasons: refusals.map((refusal) => explainRefusal(refusal, {
      date: params.date, startMs: start.getTime(), tz, timeFormat, serviceName, durationMinutes, practitionerName, hoursAreShared: !capacityOn,
    })),
    ownerMayOverride: practitioner.role === "owner" && ownerMayOverride(refusals),
    nearest: nearest && opening(nearest),
    searchedThrough,
  });

  if (capacityOn && studio.practitioner_capacity_booking_enabled !== true) return refused([{ kind: "bookings_paused" }], null, null);
  if (capacityOn && !assigned?.data) return refused([{ kind: "service_not_offered" }], null, null);

  // Constraint: same arguments as bookAppointmentForClientAction, so booking gives the same answer.
  const evaluate = (date: string) =>
    evaluateAvailableSlots(supabase, studio, date, durationMinutes, undefined, practitionerId, INTERNAL_SLOT_PACKING);
  try {
    const day = await evaluate(params.date);
    const isFuture = isFutureStart(start.getTime(), now);
    const refusals: CheckRefusal[] = isFuture ? day.refusalsAt(start.getTime()) : [{ kind: "in_the_past" }];
    if (refusals.length === 0) {
      return { ok: true, bookable: true, opening: opening(day.slots.find((slot) => Date.parse(slot.start) === start.getTime())!) };
    }
    const sameDay = nearestSlot(filterFutureSlots(day.slots, now), start.getTime());
    if (sameDay) return refused(refusals, sameDay, null);

    const today = localDateString(now, tz);
    const earliest = addDays(params.date, -DAYS_BACK);
    const from = earliest > today ? earliest : today;
    const through = addDays(params.date > today ? params.date : today, DAYS_AHEAD);
    const dates: string[] = [];
    for (let date = from; date <= through; date = addDays(date, 1)) dates.push(date);
    const range = await loadSlotsForAuthorizedDates(supabase, {
      studioId: studio.id,
      timezone: tz,
      bufferMinutes: studio.buffer_minutes,
      serviceDurationMinutes: durationMinutes,
      practitionerCapacityEnabled: capacityOn,
      practitionerId,
    }, dates, now, { packing: INTERNAL_SLOT_PACKING });
    if (!range.ok) return readFailure("nearest");
    const candidate = nearestSlot(range.byDate.flatMap(({ slots }) => slots), start.getTime());
    if (!candidate) return refused(refusals, null, through);
    const otherDate = localDateString(new Date(candidate.start), tz);
    const confirmed = await evaluate(otherDate);
    const sameClockTime = utcInstantFromLocal(otherDate, params.localTime, tz).getTime();
    return refused(refusals, nearestSlot(filterFutureSlots(confirmed.slots, now), sameClockTime), through);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    return readFailure("availability");
  }
}
