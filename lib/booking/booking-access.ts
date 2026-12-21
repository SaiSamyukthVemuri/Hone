import "server-only";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { getFirstVisitCapability, type FirstVisitCapability } from "@/lib/booking/first-visit-capability";

export type BookingAccess =
  | { kind: "portal"; studioId: string; clientId: string; holdId: null }
  | { kind: "first_visit"; studioId: string; clientId: string; holdId: string };

export type BookingAccessResult =
  | { ok: true; session: BookingAccess }
  | { ok: false; code: "session_expired" | "portal_disabled" | "unavailable"; error: string };

// Security: a first-visit capability only ever grants its own hold; otherwise the portal session wins.
export async function requireBookingAccessForAction(expiredMessage: string, holdId?: string | null): Promise<BookingAccessResult> {
  if (holdId) {
    const own = await getFirstVisitCapability();
    if (own && own.holdId === holdId) return { ok: true, session: firstVisitAccess(own) };
  }
  const portal = await requirePortalSessionForAction(expiredMessage);
  if (portal.ok) {
    return { ok: true, session: { kind: "portal", studioId: portal.session.studioId, clientId: portal.session.clientId, holdId: null } };
  }
  const capability = await getFirstVisitCapability();
  if (!capability) return portal;
  return { ok: true, session: firstVisitAccess(capability) };
}

function firstVisitAccess(c: FirstVisitCapability): BookingAccess {
  return { kind: "first_visit", studioId: c.studioId, clientId: c.clientId, holdId: c.holdId };
}
