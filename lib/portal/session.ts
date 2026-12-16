import "server-only";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { generateRawToken, hashToken } from "./tokens";
import { loadClientSelfServicePolicy } from "@/lib/booking/client-self-service-policy-store";
import { clientPortalDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { dbErrorCode } from "@/lib/logging/error-class";
import { linkFirstVisitBookings } from "./first-visit-link";
import { resolvePortalReturn, type PortalReturn, type PortalReturnTarget } from "./return-link";

const COOKIE_NAME = "hone_portal_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type PortalSession = {
  id: string;
  studioId: string;
  clientId: string;
  expiresAt: string;
};

export type PortalSessionState =
  | { kind: "none" }
  | { kind: "unavailable" }
  | { kind: "disabled"; studioName: string | null }
  | { kind: "active"; session: PortalSession };

export async function getCurrentPortalSessionState(
  { recordVisit = true }: { recordVisit?: boolean } = {},
): Promise<PortalSessionState> {
  const session = await readCurrentPortalSession();
  if (session === undefined) return { kind: "unavailable" };
  if (session === null) return { kind: "none" };
  const policy = await loadClientSelfServicePolicy(
    createAdminClient(),
    session.studioId,
  ).catch(() => ({ ok: false as const }));
  if (!policy.ok) return { kind: "unavailable" };
  if (!policy.policy.portal) {
    return { kind: "disabled", studioName: policy.studioName };
  }
  if (recordVisit) touchPortalSessionSeen({ id: session.id }, new Date().toISOString());
  return { kind: "active", session };
}

export async function portalReturnFor(target: PortalReturnTarget): Promise<PortalReturn> {
  return resolvePortalReturn(await getCurrentPortalSessionState({ recordVisit: false }), target);
}

export async function getCurrentPortalSession(): Promise<PortalSession | null> {
  const state = await getCurrentPortalSessionState();
  return state.kind === "active" ? state.session : null;
}

export async function requirePortalSessionForAction(
  expiredMessage: string,
): Promise<
  | { ok: true; session: PortalSession }
  | { ok: false; code: "session_expired" | "portal_disabled" | "unavailable"; error: string }
> {
  const state = await getCurrentPortalSessionState();
  if (state.kind === "active") return { ok: true, session: state.session };
  if (state.kind === "unavailable") {
    return { ok: false, code: "unavailable", error: "We couldn’t check your portal access. Please try again." };
  }
  if (state.kind === "disabled") {
    return {
      ok: false,
      code: "portal_disabled",
      error: clientPortalDisabledMessage(state.studioName),
    };
  }
  return { ok: false, code: "session_expired", error: expiredMessage };
}

function touchPortalSessionSeen(data: { id: string }, nowIso: string): void {
  const admin = createAdminClient();
  void admin
    .from("client_portal_sessions")
    .update({ last_seen_at: nowIso })
    .eq("id", data.id)
    .then(
      ({ error: touchError }) => {
        if (touchError) {
          console.error(
            JSON.stringify({
              event: "portal_session_last_seen_update_failed",
              code: dbErrorCode(touchError),
              timestamp: new Date().toISOString(),
            }),
          );
        }
      },
      () => {
        console.error(
          JSON.stringify({
            event: "portal_session_last_seen_update_failed",
            timestamp: new Date().toISOString(),
          }),
        );
      },
    );

}

type StoredPortalSession = {
  id: string;
  studio_id: string;
  client_id: string;
  expires_at: string;
  revoked_at: string | null;
  scope: string;
  client: { id: string; studio_id: string; archived_at: string | null } | null;
};

async function readCurrentPortalSession(): Promise<PortalSession | null | undefined> {
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (!raw || raw.length === 0) return null;

  const tokenHash = hashToken(raw);
  const admin = createAdminClient();

  try {
    const { data, error } = await admin
      .from("client_portal_sessions")
      .select("id, studio_id, client_id, expires_at, revoked_at, scope, client:clients!client_portal_sessions_client_id_fkey(id, studio_id, archived_at)")
      .eq("session_token_hash", tokenHash)
      .maybeSingle<StoredPortalSession>();
    if (error) throw error;
    if (!data || data.revoked_at || !(Date.parse(data.expires_at) > Date.now())) return null;
    // Security: a booking-scoped first-visit session never opens the full portal.
    if (data.scope !== "full") return null;
    if (
      !data.client ||
      data.client.archived_at !== null ||
      data.client.id !== data.client_id ||
      data.client.studio_id !== data.studio_id
    ) return null;
    return {
      id: data.id,
      studioId: data.studio_id,
      clientId: data.client_id,
      expiresAt: data.expires_at,
    };
  } catch (error) {
    console.error(JSON.stringify({
      event: "portal_session_lookup_failed",
      code: dbErrorCode(error),
      timestamp: new Date().toISOString(),
    }));
    return undefined;
  }
}

export async function createPortalSession(params: {
  studioId: string;
  clientId: string;
}): Promise<void> {
  const policy = await loadClientSelfServicePolicy(createAdminClient(), params.studioId);
  if (!policy.ok || !policy.policy.portal) {
    throw new Error("Portal session refused: client portal access is off");
  }
  const raw = generateRawToken();
  const tokenHash = hashToken(raw);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const admin = createAdminClient();
  const { error } = await admin.from("client_portal_sessions").insert({
    studio_id: params.studioId,
    client_id: params.clientId,
    session_token_hash: tokenHash,
    expires_at: expiresAt.toISOString(),
  });
  if (error) {
    throw new Error(
      `Failed to create portal session: ${error.code ?? "unknown"}`,
    );
  }
  // Constraint: a failed link never blocks sign-in; the booking stays on its own record for staff.
  await linkFirstVisitBookings(admin, params).catch(() => null);

  const jar = await cookies();
  jar.set({
    name: COOKIE_NAME,
    value: raw,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroyPortalSession(): Promise<void> {
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (raw && raw.length > 0) {
    const tokenHash = hashToken(raw);
    const admin = createAdminClient();
    const { error } = await admin
      .from("client_portal_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("session_token_hash", tokenHash)
      .is("revoked_at", null);
    if (error) {
      console.error(
        JSON.stringify({
          event: "portal_session_revoke_failed",
          code: dbErrorCode(error),
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }
  jar.set({
    name: COOKIE_NAME,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(0),
  });
}
