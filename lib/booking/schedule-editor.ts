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
