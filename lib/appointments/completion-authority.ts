// Who may mark an appointment COMPLETED (Sam, decision 3 of 1 Nov, with HON-48's covering rule of 5 Dec):
// an owner may complete any appointment in their studio; a practitioner only one ASSIGNED to them. A
// covering practitioner completes once a handover (0415, hand_over_appointment) assigns the visit to them.
// Completion never implies payment, so nothing here reads or grants anything financial. Any other role has
// no path. 0415's mark_appointment_complete enforces the same rule; this is the app half (#1315).
//
// An UNASSIGNED appointment (practitioner_id null) is owner-only. PINNED pending Sam's decision: changing it
// is this line and the "v_assigned is null" arm in 0415's mark_appointment_complete.
export function canCompleteAppointment(
  actor: { id: string; role: string | null | undefined },
  assignedPractitionerId: string | null | undefined,
): boolean {
  if (actor.role === "owner") return true;
  if (actor.role !== "practitioner") return false;
  return typeof assignedPractitionerId === "string" && assignedPractitionerId === actor.id;
}
