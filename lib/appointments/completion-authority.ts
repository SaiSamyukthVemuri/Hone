export function canCompleteAppointment(
  actor: { id: string; role: string | null | undefined },
  assignedPractitionerId: string | null | undefined,
): boolean {
  if (actor.role === "owner") return true;
  if (actor.role !== "practitioner") return false;
  return typeof assignedPractitionerId === "string" && assignedPractitionerId === actor.id;
}
