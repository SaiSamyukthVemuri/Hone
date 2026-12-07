import { clientPortalDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { UNAVAILABLE_PUBLIC_BOOKING_MESSAGE } from "@/lib/booking/readiness";

export type PortalRebookRefusalCode =
  | "session_expired"
  | "unavailable"
  | "service_unavailable"
  | "slot_taken"
  | "outside_window"
  | "studio_unavailable"
  | "portal_disabled";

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

export const PORTAL_REBOOK_REFUSALS: Readonly<
  Record<PortalRebookRefusalCode, string>
> = Object.freeze({
  session_expired: PORTAL_REBOOK_SESSION_EXPIRED,
  unavailable: PORTAL_REBOOK_GENERIC_REFUSAL,
  service_unavailable: PORTAL_REBOOK_SERVICE_UNAVAILABLE,
  slot_taken: PORTAL_REBOOK_SLOT_TAKEN,
  outside_window: PORTAL_REBOOK_OUTSIDE_WINDOW,
  studio_unavailable: PORTAL_REBOOK_STUDIO_UNAVAILABLE,
  portal_disabled: PORTAL_REBOOK_PORTAL_DISABLED,
});
