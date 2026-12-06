// HON-48 / HON-44 (Sam, 5 Dec 2026): practitioner handover and Ready for checkout.
//
// Pure helpers shared by the server actions and the appointment page. The database commands in 0415
// (hand_over_appointment, mark_appointment_ready_for_checkout) are the authority: they resolve the actor
// from auth.uid(), re-check every rule under lock, and write the log, audit row and owner notification in
// the same transaction as the change. Nothing here can grant what they refuse.

export type ActionOutcome = { ok: true; message: string } | { ok: false; error: string };

/** UI hint only: who is offered the handover control. */
export function canHandOverAppointment(
  actor: { id: string; role: string | null | undefined },
  appointment: { practitionerId: string | null; status: string },
): boolean {
  if (appointment.status !== "confirmed") return false;
  if (actor.role === "owner") return true;
  return actor.role === "practitioner" && appointment.practitionerId === actor.id;
}

/** UI hint only: who is offered Ready for checkout. */
export function canMarkReadyForCheckout(
  actor: { id: string; role: string | null | undefined },
  appointment: { practitionerId: string | null; status: string },
): boolean {
  if (appointment.status !== "completed") return false;
  if (actor.role === "owner") return true;
  return actor.role === "practitioner" && appointment.practitionerId === actor.id;
}

const STALE = "This appointment changed in another window. Refresh and try again.";
const NOT_WORKING = "That practitioner isn't working at this time.";

const HANDOVER_REFUSALS: Record<string, string> = {
  not_authorized: "Only the assigned practitioner or the studio owner can hand over this appointment.",
  appointment_not_found: "Appointment not found.",
  appointment_not_open: "Only a confirmed appointment can be handed over.",
  stale_appointment: STALE,
  request_key_reused: STALE,
  same_practitioner: "Choose a different practitioner.",
  invalid_practitioner: "That practitioner isn't available for this appointment.",
  not_eligible: "That practitioner doesn't offer this service.",
  booking_paused: "Booking is paused for this studio.",
  practitioner_closed: NOT_WORKING,
  outside_availability: NOT_WORKING,
  buffer_conflict: "That practitioner is busy at this time.",
};

export const HANDOVER_CONFLICT_MESSAGE = HANDOVER_REFUSALS.buffer_conflict;
export const HANDOVER_GENERIC_FAILURE = "We couldn't hand over this appointment. Please try again.";

export function handoverOutcome(result: string | null | undefined): ActionOutcome {
  if (result === "handed_over" || result === "already_handed_over") {
    return { ok: true, message: "Appointment handed over." };
  }
  return { ok: false, error: (result && HANDOVER_REFUSALS[result]) || HANDOVER_GENERIC_FAILURE };
}

export const READY_GENERIC_FAILURE = "We couldn't mark this visit ready for checkout. Please try again.";

export function readyForCheckoutOutcome(result: string | null | undefined): ActionOutcome {
  switch (result) {
    case "marked":
    case "already_marked":
      return { ok: true, message: "Marked ready for checkout." };
    case "not_completed":
      return { ok: false, error: "Mark the visit completed first." };
    case "not_authorized":
      return { ok: false, error: "Only the assigned practitioner or the studio owner can mark this visit ready for checkout." };
    case "appointment_not_found":
      return { ok: false, error: "Appointment not found." };
    default:
      return { ok: false, error: READY_GENERIC_FAILURE };
  }
}

/**
 * The application can deploy before 0415 is applied. A missing function (PostgREST PGRST202, Postgres
 * 42883) or table (42P01) then means "not available yet", never a crash.
 */
export function isMissingCommand(error: { code?: string | null } | null | undefined): boolean {
  const code = error?.code;
  return code === "PGRST202" || code === "42883" || code === "42P01" || code === "PGRST205";
}
