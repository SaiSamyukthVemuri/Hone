import "server-only";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { getFirstVisitCapability } from "@/lib/booking/first-visit-capability";

export type BookingAccess =
  | { kind: "portal"; studioId: string; clientId: string; holdId: null }
  | { kind: "first_visit"; studioId: string; clientId: string; holdId: string };

export type BookingAccessResult =
  | { ok: true; session: BookingAccess }
  | { ok: false; code: "session_expired" | "portal_disabled" | "unavailable"; error: string };

// Security: the full portal session wins; a first-visit capability only ever grants its own hold.
export async function requireBookingAccessForAction(expiredMessage: string): Promise<BookingAccessResult> {
  const portal = await requirePortalSessionForAction(expiredMessage);
  if (portal.ok) {
    return { ok: true, session: { kind: "portal", studioId: portal.session.studioId, clientId: portal.session.clientId, holdId: null } };
  }
  const capability = await getFirstVisitCapability();
  if (!capability) return portal;
  return {
    ok: true,
    session: { kind: "first_visit", studioId: capability.studioId, clientId: capability.clientId, holdId: capability.holdId },
  };
}
