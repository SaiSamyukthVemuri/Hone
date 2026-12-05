// HON-48: who may change which availability scope.
//
//   an active OWNER may change any scope in their studio: studio-wide (null)
//   or any practitioner;
//   an active PRACTITIONER may change only their OWN practitioner scope.
//
// This mirrors the database rule `schedule_editor_allowed` (migration 0414),
// which every availability write command checks again, so a direct
// server-action call and a direct RPC call are refused for the same cases.

export const SELF_ONLY_AVAILABILITY_MESSAGE =
  "You can change only your own availability.";

export type ScheduleEditor = { id: string; role: string };

export function scheduleEditorAllowed(
  actor: ScheduleEditor,
  scopePractitionerId: string | null,
): boolean {
  if (actor.role === "owner") return true;
  return (
    actor.role === "practitioner" &&
    scopePractitionerId !== null &&
    scopePractitionerId === actor.id
  );
}
