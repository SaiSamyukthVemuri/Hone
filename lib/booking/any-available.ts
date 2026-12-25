type AnyAvailableStudio = {
  practitioner_capacity_enabled?: boolean | null;
  practitioner_capacity_booking_enabled?: boolean | null;
  practitioner_hours_enabled?: boolean | null;
  public_practitioner_choice_enabled?: boolean | null;
};

// Constraint: same rule as create_public_booking_hold and create_public_appointment_v2 (0566).
export function anyAvailableUnionServiceId(studio: AnyAvailableStudio, serviceId: string): string | null {
  const on = studio.practitioner_capacity_enabled === true
    ? studio.practitioner_capacity_booking_enabled === true
    : studio.public_practitioner_choice_enabled === true || studio.practitioner_hours_enabled === true;
  return on ? serviceId : null;
}

// Constraint: same rule as create_public_appointment (0566), which books without a hold.
export function anyAvailableWithoutHoldServiceId(studio: AnyAvailableStudio, serviceId: string): string | null {
  return studio.practitioner_capacity_enabled !== true && studio.practitioner_hours_enabled === true ? serviceId : null;
}
