import "server-only";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { generateRawToken, hashToken } from "@/lib/portal/tokens";
import { dbErrorCode } from "@/lib/logging/error-class";

export const FIRST_VISIT_COOKIE = "hone_booking_session";
export const FIRST_VISIT_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export type FirstVisitCapability = {
  sessionId: string;
  studioId: string;
  clientId: string;
  holdId: string;
  expiresAt: string;
};

type StoredBookingSession = {
  id: string;
  studio_id: string;
  client_id: string;
  booking_hold_id: string | null;
  expires_at: string;
  revoked_at: string | null;
  scope: string;
  client: { id: string; studio_id: string; archived_at: string | null; first_visit_isolated_at: string | null } | null;
};

export async function readFirstVisitCookieHash(): Promise<string | null> {
  const raw = (await cookies()).get(FIRST_VISIT_COOKIE)?.value;
  return raw && raw.length > 0 ? hashToken(raw) : null;
}

// Security: only a booking-scoped session of a new isolated client resolves.
export async function getFirstVisitCapability(): Promise<FirstVisitCapability | null> {
  const tokenHash = await readFirstVisitCookieHash();
  if (!tokenHash) return null;
  const { data, error } = await createAdminClient()
    .from("client_portal_sessions")
    .select("id, studio_id, client_id, booking_hold_id, expires_at, revoked_at, scope, client:clients!client_portal_sessions_client_id_fkey(id, studio_id, archived_at, first_visit_isolated_at)")
    .eq("session_token_hash", tokenHash)
    .maybeSingle<StoredBookingSession>();
  if (error) {
    console.error(JSON.stringify({ event: "first_visit_session_lookup_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return null;
  }
  return capabilityFromRow(data, Date.now());
}

export function capabilityFromRow(data: StoredBookingSession | null, now: number): FirstVisitCapability | null {
  if (!data || data.scope !== "booking" || data.revoked_at || !data.booking_hold_id) return null;
  if (!(Date.parse(data.expires_at) > now)) return null;
  const c = data.client;
  if (!c || c.archived_at !== null || c.first_visit_isolated_at === null) return null;
  if (c.id !== data.client_id || c.studio_id !== data.studio_id) return null;
  return {
    sessionId: data.id,
    studioId: data.studio_id,
    clientId: data.client_id,
    holdId: data.booking_hold_id,
    expiresAt: data.expires_at,
  };
}

export function newFirstVisitSessionToken(): { raw: string; hash: string; expiresAt: Date } {
  const raw = generateRawToken();
  return { raw, hash: hashToken(raw), expiresAt: new Date(Date.now() + FIRST_VISIT_SESSION_TTL_MS) };
}

export async function setFirstVisitCookie(raw: string, expiresAt: Date): Promise<void> {
  (await cookies()).set({
    name: FIRST_VISIT_COOKIE,
    value: raw,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}
