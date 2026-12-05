// The two ways the database refuses a front-desk write that the app did not pre-empt (0390): raised (P0001) by the invitation and
// receptionist triggers and by add_studio_receptionist, whose uuid return cannot carry a status. The database is the authority; the
// app's own pre-check exists only to give a good message early, and a race still lands here.

export const FRONT_DESK_NOT_ENABLED = "front_desk_not_enabled";
export const FRONT_DESK_SEAT_LIMIT = "front_desk_seat_limit_reached";

// Each names the condition and the owner's next step (DESIGN.md LAW 7).
export const FRONT_DESK_OFF_MESSAGE =
  "Front Desk isn't switched on for this studio yet, so receptionists can't be invited. Contact Hone to turn it on.";
export const FRONT_DESK_FULL_MESSAGE =
  "All of this studio's front-desk seats are in use. Deactivate a receptionist or revoke a pending receptionist invitation to free one, or contact Hone for more seats.";

/** A plain message for a seat refusal raised by the database, or null when the error is something else. */
export function seatRefusalMessage(error: { message?: string } | null | undefined): string | null {
  const m = error?.message ?? "";
  if (m.includes(FRONT_DESK_SEAT_LIMIT)) return FRONT_DESK_FULL_MESSAGE;
  if (m.includes(FRONT_DESK_NOT_ENABLED)) return FRONT_DESK_OFF_MESSAGE;
  return null;
}

/** The only codes the Team page accepts in `?seats=` (set by the reactivation action when the database refuses); anything else shows nothing. */
export function seatsNoticeMessage(code: unknown): string | null {
  return code === "off" ? FRONT_DESK_OFF_MESSAGE : code === "full" ? FRONT_DESK_FULL_MESSAGE : null;
}
