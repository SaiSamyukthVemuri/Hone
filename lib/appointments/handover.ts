export type ActionOutcome = { ok: true; message: string } | { ok: false; error: string };

export function canHandOverAppointment(
  actor: { id: string; role: string | null | undefined },
  appointment: { practitionerId: string | null; status: string },
): boolean {
  if (appointment.status !== "confirmed") return false;
  if (actor.role === "owner") return true;
  return actor.role === "practitioner" && appointment.practitionerId === actor.id;
}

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

export function isMissingCommand(error: { code?: string | null } | null | undefined): boolean {
  const code = error?.code;
  return code === "PGRST202" || code === "42883" || code === "42P01" || code === "PGRST205";
}
