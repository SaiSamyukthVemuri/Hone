// HON-48 slice 1b (migration 0417): whether a practitioner's OWN working hours
// (weekly hours and date overrides) apply in this studio. They apply in
// capacity mode, or when the owner has turned on the separate
// practitioner-hours switch. Mirrors public.studio_practitioner_hours_on.
//
// This decides only the WINDOW. Capacity alone still decides resource keys
// (parallel bookings), scoped blocks and breaks, and service eligibility.
export function practitionerHoursOn(studio: {
  practitioner_capacity_enabled?: boolean | null;
  practitioner_hours_enabled?: boolean | null;
}): boolean {
  return studio.practitioner_capacity_enabled === true || studio.practitioner_hours_enabled === true;
}
