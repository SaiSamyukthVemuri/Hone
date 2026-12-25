import type { SupabaseClient } from "@supabase/supabase-js";
import type { Studio } from "@/lib/types/database";
import { getAvailableSlots, type Slot } from "@/lib/booking/slots";
import { anyAvailableWithoutHoldServiceId } from "@/lib/booking/any-available";
import { loadSlotsForAuthorizedDates, type PublicRangeContext } from "@/lib/booking/public-slot-range";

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
): Promise<Slot[]> {
  if (anyAvailableWithoutHoldServiceId(studio, service.id) === null) {
    const { default_duration_minutes: serviceDurationMinutes } = service;
    const practitionerId = null;
    return getAvailableSlots(
      admin,
      publicSlotEngineStudio(studio),
      dateStr,
      serviceDurationMinutes,
      undefined,
      practitionerId,
    );
  }
  const range = await loadSlotsForAuthorizedDates(admin, slotContext(studio, service), [dateStr], new Date());
  if (!range.ok) throw new Error("availability_read_failed: any available");
  return range.byDate[0]?.slots ?? [];
}

function slotContext(
  studio: PublicSlotStudio,
  service: { id: string; default_duration_minutes: number },
): Omit<PublicRangeContext, "publicBookingHorizonMonths"> {
  const engine = publicSlotEngineStudio(studio);
  return {
    studioId: engine.id,
    timezone: engine.timezone,
    bufferMinutes: engine.buffer_minutes,
    serviceDurationMinutes: service.default_duration_minutes,
    practitionerCapacityEnabled: engine.practitioner_capacity_enabled,
    practitionerHoursEnabled: engine.practitioner_hours_enabled,
    practitionerId: null,
    anyAvailableServiceId: anyAvailableWithoutHoldServiceId(studio, service.id),
  };
}

export function publicRangeContext(
  studio: PublicSlotStudio & Pick<Studio, "public_booking_horizon_months">,
  service: { id: string; default_duration_minutes: number },
): PublicRangeContext {
  return { ...slotContext(studio, service), publicBookingHorizonMonths: studio.public_booking_horizon_months };
}
