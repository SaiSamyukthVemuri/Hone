import { clientPortalDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { UNAVAILABLE_PUBLIC_BOOKING_MESSAGE } from "@/lib/booking/readiness";

export type PortalRebookRefusalCode =
  | "session_expired"
  | "unavailable"
  | "service_unavailable"
  | "slot_taken"
  | "outside_window"
  | "studio_unavailable"
  | "portal_disabled"
  | "steps_pending"
  | "hold_expired"
  | "new_clients_closed"
  | "policy_changed";

export const PORTAL_REBOOK_SESSION_EXPIRED =
  "Your session has ended. Please sign in again to book.";

export const PORTAL_REBOOK_GENERIC_REFUSAL =
  "We couldn't complete that booking. Please try again in a moment, or contact the studio.";

export const PORTAL_REBOOK_SERVICE_UNAVAILABLE =
  "That service is no longer available. Please choose another.";

export const PORTAL_REBOOK_SLOT_TAKEN =
  "That time is no longer available. Please choose another time.";

export const PORTAL_REBOOK_OUTSIDE_WINDOW =
  "That date is outside the booking window.";

export const PORTAL_REBOOK_STUDIO_UNAVAILABLE = UNAVAILABLE_PUBLIC_BOOKING_MESSAGE;

export const PORTAL_REBOOK_PORTAL_DISABLED = clientPortalDisabledMessage(null);

export const PORTAL_BOOKING_STEPS_PENDING =
  "Please finish your intake and sign your forms before confirming.";

export const PORTAL_BOOKING_HOLD_EXPIRED =
  "Your reserved time has ended. Please choose a time again.";

export const PORTAL_BOOKING_NEW_CLIENTS_CLOSED =
  "This studio isn't taking new clients online right now. Please contact the studio.";

export const PORTAL_BOOKING_POLICY_CHANGED =
  "The studio updated its booking policy. Reload the page to read it, then confirm again.";
