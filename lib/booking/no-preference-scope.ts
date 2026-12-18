// Constraint: 0566 narrows No preference only on capacity-off studios.
export function noPreferenceServiceId(
  studio: { practitioner_capacity_enabled?: boolean | null },
  serviceId: string,
  practitionerId: string | null | undefined,
): string | null {
  return practitionerId == null && studio.practitioner_capacity_enabled !== true ? serviceId : null;
}
