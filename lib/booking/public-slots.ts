import type { SupabaseClient } from "@supabase/supabase-js";
import type { Studio } from "@/lib/types/database";
import { getAvailableSlots, type Slot } from "@/lib/booking/slots";
import type { PublicRangeContext } from "@/lib/booking/public-slot-range";

// HON-48. The ONE place the public booking surfaces describe a studio and a
// practitioner choice to the slot engines.
//
// Three surfaces must offer exactly what the booking command accepts: the day's
// times, "Next available", and the advisory recheck before submit. They used to
// each build the engine's studio object inline, so a new scheduling input (for
// example the owner's practitioner-hours switch) had to be remembered three
// times. Each of them now goes through here.
//
// A named practitioner gets their own hours when individual hours apply
// (capacity, or the owner's practitioner-hours switch, 0417), and the studio's
// otherwise. Bookings stay studio-wide unless capacity is on.
//
// A named practitioner is validated by `validate_public_booking_slot_v2`.
// No preference (`practitionerId` null) goes to the legacy studio-wide
// commands. tests/db/public-choice-display-parity.db.test.ts proves, at every
// time of a day, that a time is shown exactly when the command would accept it.

export type PublicSlotStudio = Pick<
  Studio,
  | "id"
  | "timezone"
  | "default_appointment_duration_minutes"
  | "buffer_minutes"
  | "practitioner_capacity_enabled"
  | "practitioner_hours_enabled"
>;

/** The studio as the slot engine reads it for a public surface. */
export function publicSlotEngineStudio(studio: PublicSlotStudio) {
  return {
    id: studio.id,
    timezone: studio.timezone,
    default_appointment_duration_minutes: studio.default_appointment_duration_minutes,
    buffer_minutes: studio.buffer_minutes,
    // Capacity: the practitioner's own hours AND their own bookings.
    practitioner_capacity_enabled: studio.practitioner_capacity_enabled,
    // 0417 switch: the practitioner's own hours, bookings still studio-wide.
    practitioner_hours_enabled: studio.practitioner_hours_enabled,
  };
}

/** The day's offerable times for a public visitor: a named practitioner's, or the studio's for No preference. */
export function getPublicSlots(
  admin: SupabaseClient,
  studio: PublicSlotStudio,
  dateStr: string,
  serviceDurationMinutes: number,
  practitionerId: string | null,
): Promise<Slot[]> {
  return getAvailableSlots(
    admin,
    publicSlotEngineStudio(studio),
    dateStr,
    serviceDurationMinutes,
    undefined,
    practitionerId,
  );
}

/** The range loader's context for "Next available", built from the same studio fields. */
export function publicRangeContext(
  studio: PublicSlotStudio & Pick<Studio, "public_booking_horizon_months">,
  serviceDurationMinutes: number,
  practitionerId: string | null,
): PublicRangeContext {
  const engine = publicSlotEngineStudio(studio);
  return {
    studioId: engine.id,
    timezone: engine.timezone,
    publicBookingHorizonMonths: studio.public_booking_horizon_months,
    bufferMinutes: engine.buffer_minutes,
    serviceDurationMinutes,
    practitionerCapacityEnabled: engine.practitioner_capacity_enabled,
    practitionerHoursEnabled: engine.practitioner_hours_enabled,
    practitionerId,
  };
}
