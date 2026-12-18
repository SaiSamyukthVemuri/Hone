import type { SupabaseClient } from "@supabase/supabase-js";
import type { Studio } from "@/lib/types/database";
import { getAvailableSlots, type Slot } from "@/lib/booking/slots";
import type { PublicRangeContext } from "@/lib/booking/public-slot-range";
import { narrowToNoPreference } from "@/lib/booking/no-preference-slots";
import { noPreferenceServiceId } from "@/lib/booking/no-preference-scope";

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

export async function getPublicSlots(
  admin: SupabaseClient,
  studio: PublicSlotStudio,
  dateStr: string,
  service: { id: string; default_duration_minutes: number },
  practitionerId: string | null,
): Promise<Slot[]> {
  const slots = await getAvailableSlots(
    admin,
    publicSlotEngineStudio(studio),
    dateStr,
    service.default_duration_minutes,
    undefined,
    practitionerId,
  );
  if (noPreferenceServiceId(studio, service.id, practitionerId) == null) return slots;
  const kept = await narrowToNoPreference(admin, studio.id, service.id, service.default_duration_minutes, [
    { date: dateStr, slots },
  ]);
  return kept[0]?.slots ?? [];
}

export function publicRangeContext(
  studio: PublicSlotStudio & Pick<Studio, "public_booking_horizon_months">,
  service: { id: string; default_duration_minutes: number },
  practitionerId: string | null,
): PublicRangeContext {
  const engine = publicSlotEngineStudio(studio);
  return {
    studioId: engine.id,
    timezone: engine.timezone,
    publicBookingHorizonMonths: studio.public_booking_horizon_months,
    bufferMinutes: engine.buffer_minutes,
    serviceDurationMinutes: service.default_duration_minutes,
    practitionerCapacityEnabled: engine.practitioner_capacity_enabled,
    practitionerHoursEnabled: engine.practitioner_hours_enabled,
    practitionerId,
    noPreferenceServiceId: noPreferenceServiceId(studio, service.id, practitionerId),
  };
}
