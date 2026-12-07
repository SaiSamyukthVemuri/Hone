import { clientPortalDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { UNAVAILABLE_PUBLIC_BOOKING_MESSAGE } from "@/lib/booking/readiness";

export type PortalRebookRefusalCode =
  | "session_expired"
  /**
   * Anything that is not the client's to fix: a DB read that failed, an
   * archived client, a studio row that would not load, a command refusal
   * naming tenancy or eligibility. Deliberately ONE code for all of them.
   */
  | "unavailable"
  /** The chosen service is no longer active, or is not this studio's. */
  | "service_unavailable"
  /** The chosen time is gone, in the past, or was never an offered slot. */
  | "slot_taken"
  /** The chosen date lies outside the studio's public booking horizon. */
  | "outside_window"
  /**
   * The studio is not publicly bookable at all — no active service, or no open
   * studio-wide weekly day. Structural, not transient, so the copy must not
   * invite a retry in a moment.
   */
  | "studio_unavailable"
  /**
   * HON-47. The studio has turned client portal access off. Not transient and
   * not fixed by signing in again, so the surface must not send the client to
   * /portal/login.
   */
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
