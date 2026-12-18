export const FRONT_DESK_NOT_ENABLED = "front_desk_not_enabled";
export const FRONT_DESK_SEAT_LIMIT = "front_desk_seat_limit_reached";

export const FRONT_DESK_OFF_MESSAGE =
  "Front Desk isn't switched on for this studio yet, so receptionists can't be invited. Contact Hone to turn it on.";
export const FRONT_DESK_FULL_MESSAGE =
  "All of this studio's front-desk seats are in use. Deactivate a receptionist or revoke a pending receptionist invitation to free one, or contact Hone for more seats.";

export function seatRefusalMessage(error: { message?: string } | null | undefined): string | null {
  const m = error?.message ?? "";
  if (m.includes(FRONT_DESK_SEAT_LIMIT)) return FRONT_DESK_FULL_MESSAGE;
  if (m.includes(FRONT_DESK_NOT_ENABLED)) return FRONT_DESK_OFF_MESSAGE;
  return null;
}

export function seatsNoticeMessage(code: unknown): string | null {
  return code === "off" ? FRONT_DESK_OFF_MESSAGE : code === "full" ? FRONT_DESK_FULL_MESSAGE : null;
}
