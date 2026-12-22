import type { SupabaseClient } from "@supabase/supabase-js";
import type { Studio } from "@/lib/types/database";
import { getAvailableSlots, type Slot } from "@/lib/booking/slots";
import type { PublicRangeContext } from "@/lib/booking/public-slot-range";

export type PublicSlotStudio = Pick<
  Studio,
  | "id"
  | "timezone"
  | "default_appointment_duration_minutes"
  | "buffer_minutes"
  | "practitioner_capacity_enabled"
  | "practitioner_hours_enabled"
>;

export function publicSlotEngineStudio(studio: PublicSlotStudio) {
  return {
    id: studio.id,
    timezone: studio.timezone,
    default_appointment_duration_minutes: studio.default_appointment_duration_minutes,
    buffer_minutes: studio.buffer_minutes,
    practitioner_capacity_enabled: studio.practitioner_capacity_enabled,
    practitioner_hours_enabled: studio.practitioner_hours_enabled,
  };
}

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
