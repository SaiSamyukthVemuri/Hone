"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  OAUTH_NONCE_COOKIE,
  OAUTH_STATE_TTL_SECONDS,
  getGoogleOAuthClient,
  oauthCookieSecure,
  safeReturnPath,
} from "@/lib/google-calendar/config";
import {
  hasRequiredEventScopes,
  isCalendarDestinationMode,
  requiredEventScopeFor,
  requiredEventScopesForDestination,
} from "@/lib/google-calendar/destination-scopes";
import {
  decryptGoogleSecret,
  isGoogleTokenCryptoConfigured,
} from "@/lib/google-calendar/token-crypto";
import {
  buildAuthorizationUrl,
  createSecondaryCalendar,
  fetchCalendarList,
  findCalendarsByDescriptionToken,
  randomUrlToken,
  refreshAccessToken,
  revokeToken,
  type GoogleCalendarListEntry,
} from "@/lib/google-calendar/oauth";
import { createOAuthState } from "@/lib/google-calendar/state";
import { ConnectionWriteError } from "@/lib/google-calendar/store-write-error";
import {
  beginDedicatedProvisioningAttempt,
  releaseRefusedCalendarAttempt,
  designateStudioCalendarOwner,
  disconnectConnection,
  getOwnConnectionMetadata,
  getRefreshTokenCiphertext,
  markDedicatedProvisioningAmbiguous,
  markReconnectRequired,
  setDedicatedCalendarDestination,
  setDestinationMode,
  setOwnedCalendarDestination,
  setWriteCalendar,
} from "@/lib/google-calendar/connection";

type StartResult = { ok: true; url: string } | { ok: false; error: string };
type SimpleResult = { ok: true } | { ok: false; error: string };
type CalendarsResult =
  | { ok: true; calendars: GoogleCalendarListEntry[] }
  | { ok: false; error: string; reconnectRequired?: boolean };

const DEDICATED_CALENDAR_NAME = "Hone Appointments";
const OWNER_SAVE_ERROR = "Couldn't update the studio calendar. Please try again.";
const PROVISIONING_MARKER_PREFIX = "hone-provisioning-attempt:";
function provisioningDescription(attemptToken: string): string {
  return `Created by Hone for appointment scheduling. Do not delete. [${PROVISIONING_MARKER_PREFIX}${attemptToken}]`;
}

async function requireConnectionContext() {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (studio.google_calendar_connection_enabled !== true) {
    return { ok: false as const, error: "Google Calendar is not enabled for this studio." };
  }
  if (!practitioner.active) {
    return { ok: false as const, error: "Inactive practitioners cannot manage a connection." };
  }
  return { ok: true as const, practitioner, studio };
}

async function requireOwnerConnectionContext() {
  const ctx = await requireConnectionContext();
  if (!ctx.ok) return ctx;
  if (ctx.practitioner.role !== "owner") {
    return { ok: false as const, error: "Only the studio owner can manage the calendar destination." };
  }
  return ctx;
}

type TokenResult =
  | { ok: true; accessToken: string }
  | { ok: false; error: string; reconnectRequired?: boolean };

async function markReconnectOrLog(studioId: string, practitionerId: string, code: string): Promise<void> {
  try {
    await markReconnectRequired(studioId, practitionerId, code);
  } catch (e) {
    if (!(e instanceof ConnectionWriteError)) throw e;
    console.error(`google_calendar_error:mint_access_token:${e.step}`);
  }
}

async function mintAccessToken(studioId: string, practitionerId: string): Promise<TokenResult> {
  const ciphertext = await getRefreshTokenCiphertext(studioId, practitionerId);
  if (!ciphertext) return { ok: false, error: "No connected Google account.", reconnectRequired: true };
  const dec = decryptGoogleSecret(ciphertext);
  if (!dec.ok) {
    await markReconnectOrLog(studioId, practitionerId, "decrypt_failed");
    return { ok: false, error: "Could not read the connection. Please reconnect.", reconnectRequired: true };
  }
  const refreshed = await refreshAccessToken(dec.secret);
  if (!refreshed.ok) {
    if (refreshed.invalidGrant) {
      await markReconnectOrLog(studioId, practitionerId, "invalid_grant");
      return { ok: false, error: "Google access was revoked. Please reconnect.", reconnectRequired: true };
    }
    return { ok: false, error: "Couldn't reach Google. Please try again." };
  }
  return { ok: true, accessToken: refreshed.accessToken };
}

export async function startGoogleCalendarConnectAction(
  returnPath?: string,
): Promise<StartResult> {
  const ctx = await requireConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  if (!isGoogleTokenCryptoConfigured() || !getGoogleOAuthClient()) {
    return { ok: false, error: "Google Calendar sync is not configured yet. Contact support." };
  }

  const existing = await getOwnConnectionMetadata(studio.id, practitioner.id);
  const forceConsent =
    !existing ||
    existing.connectionStatus === "reconnect_required" ||
    existing.connectionStatus === "revoked" ||
    existing.connectionStatus === "disconnected";

  const state = await createOAuthState({
    studioId: studio.id,
    practitionerId: practitioner.id,
    userId: practitioner.user_id ?? "",
    redirectPath: safeReturnPath(returnPath),
  });
  if (!state.ok) {
    return { ok: false, error: "Could not start the Google connection. Please try again." };
  }

  const url = buildAuthorizationUrl({
    state: state.state,
    codeChallenge: state.codeChallenge,
    loginHint: existing?.googleAccountEmail ?? undefined,
    forceConsent,
  });
  if (!url) return { ok: false, error: "Google Calendar sync is not configured yet." };

  const jar = await cookies();
  jar.set({
    name: OAUTH_NONCE_COOKIE,
    value: state.nonce,
    httpOnly: true,
    secure: oauthCookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: OAUTH_STATE_TTL_SECONDS,
  });

  return { ok: true, url };
}

export async function chooseDestinationModeAction(
  mode: string,
  returnPath?: string,
): Promise<SimpleResult> {
  const ctx = await requireOwnerConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  if (!isCalendarDestinationMode(mode)) {
    return { ok: false, error: "Choose a valid destination." };
  }
  const existing = await getOwnConnectionMetadata(studio.id, practitioner.id);
  if (!existing || existing.connectionStatus !== "connected") {
    return { ok: false, error: "Connect your Google account first." };
  }
  const r = await setDestinationMode(studio.id, practitioner.id, mode);
  if (!r.ok) {
    if (r.reason === "destination_switching_unsupported") {
      return {
        ok: false,
        error:
          "This connection already has a destination. Changing destinations isn't supported yet: disconnect to start over.",
      };
    }
    return { ok: false, error: "Couldn't save the destination. Please try again." };
  }
  revalidatePath(safeReturnPath(returnPath));
  return { ok: true };
}

export async function startGoogleCalendarEventScopeUpgradeAction(
  returnPath?: string,
): Promise<StartResult> {
  const ctx = await requireOwnerConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  if (studio.google_calendar_outbound_sync_enabled === true) {
    return { ok: false, error: "Outbound sync is enabled; the scope upgrade is managed separately." };
  }
  if (!isGoogleTokenCryptoConfigured() || !getGoogleOAuthClient()) {
    return { ok: false, error: "Google Calendar sync is not configured yet. Contact support." };
  }

  const existing = await getOwnConnectionMetadata(studio.id, practitioner.id);
  if (!existing || existing.connectionStatus === "disconnected") {
    return { ok: false, error: "Connect your Google account first." };
  }

  const mode = existing.destinationMode;
  const requiredScopes = requiredEventScopesForDestination(mode);
  const requiredScope = requiredEventScopeFor(mode);
  if (!isCalendarDestinationMode(mode) || !requiredScopes || requiredScope === null) {
    return { ok: false, error: "Choose a calendar destination first." };
  }

  const state = await createOAuthState({
    studioId: studio.id,
    practitionerId: practitioner.id,
    userId: practitioner.user_id ?? "",
    redirectPath: safeReturnPath(returnPath),
    destination: { mode, requiredScope },
  });
  if (!state.ok) {
    return { ok: false, error: "Could not start the permission upgrade. Please try again." };
  }

  const url = buildAuthorizationUrl({
    state: state.state,
    codeChallenge: state.codeChallenge,
    loginHint: existing.googleAccountEmail ?? undefined,
    forceConsent: true,
    scopes: requiredScopes,
  });
  if (!url) return { ok: false, error: "Google Calendar sync is not configured yet." };

  const jar = await cookies();
  jar.set({
    name: OAUTH_NONCE_COOKIE,
    value: state.nonce,
    httpOnly: true,
    secure: oauthCookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: OAUTH_STATE_TTL_SECONDS,
  });

  return { ok: true, url };
}

export async function provisionDedicatedCalendarAction(
  returnPath?: string,
): Promise<SimpleResult> {
  const ctx = await requireOwnerConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  if (!isGoogleTokenCryptoConfigured() || !getGoogleOAuthClient()) {
    return { ok: false, error: "Google Calendar sync is not configured yet. Contact support." };
  }

  const existing = await getOwnConnectionMetadata(studio.id, practitioner.id);
  if (!existing || existing.connectionStatus !== "connected") {
    return { ok: false, error: "Connect your Google account first." };
  }
  if (existing.destinationMode !== "dedicated_app_created") {
    return { ok: false, error: "Choose the dedicated-calendar destination first." };
  }
  if (existing.provisioningAmbiguousAt) {
    return {
      ok: false,
      error: "Multiple Hone calendars were found for this connection. It needs attention: contact support.",
    };
  }
  if (existing.appCreatedCalendarId) {
    const conv = await setDedicatedCalendarDestination(studio.id, practitioner.id, {
      calendarId: existing.appCreatedCalendarId,
      displayName: existing.selectedCalendarDisplayName ?? DEDICATED_CALENDAR_NAME,
    });
    if (!conv.ok) return { ok: false, error: "Couldn't confirm the calendar. Please try again." };
    if (!(await designateStudioCalendarOwner(studio.id, practitioner.id))) return { ok: false, error: OWNER_SAVE_ERROR };
    revalidatePath(safeReturnPath(returnPath));
    return { ok: true };
  }
  if (!hasRequiredEventScopes("dedicated_app_created", existing.grantedScopes)) {
    return { ok: false, error: "Grant calendar permission before creating the calendar." };
  }

  const token = await mintAccessToken(studio.id, practitioner.id);
  if (!token.ok) return { ok: false, error: token.error };

  const attemptToken = existing.provisioningAttemptToken ?? randomUrlToken(24);
  const rec = await findCalendarsByDescriptionToken(token.accessToken, attemptToken);
  if (!rec.ok) {
    return { ok: false, error: "Couldn't verify calendar creation. Please try again." };
  }
  if (rec.calendarIds.length > 1) {
    await markDedicatedProvisioningAmbiguous(studio.id, practitioner.id);
    return { ok: false, error: "Multiple Hone calendars were found. This connection needs attention." };
  }
  if (rec.calendarIds.length === 1) {
    const saved = await setDedicatedCalendarDestination(studio.id, practitioner.id, {
      calendarId: rec.calendarIds[0],
      displayName: DEDICATED_CALENDAR_NAME,
    });
    if (!saved.ok) return { ok: false, error: "Couldn't save the calendar. Please try again." };
    if (!(await designateStudioCalendarOwner(studio.id, practitioner.id))) return { ok: false, error: OWNER_SAVE_ERROR };
    revalidatePath(safeReturnPath(returnPath));
    return { ok: true };
  }

  // Constraint: A missing list entry cannot disprove a previous creation. Only a fresh claim may POST.
  if (existing.provisioningAttemptToken) {
    return { ok: false, error: "Google hasn't confirmed the calendar yet. Check again later. If it stays missing, contact support." };
  }
  const claim = await beginDedicatedProvisioningAttempt(studio.id, practitioner.id, attemptToken);
  if (!claim.ok) return { ok: false, error: "Couldn't confirm calendar creation. Check again shortly." };
  const created = await createSecondaryCalendar(token.accessToken, {
    summary: DEDICATED_CALENDAR_NAME,
    description: provisioningDescription(attemptToken),
  });
  if (!created.ok) {
    if (/^calendar_create_http_(400|401|403|429)$/.test(created.reason)) {
      const released = await releaseRefusedCalendarAttempt(studio.id, practitioner.id, attemptToken);
      if (!released) return { ok: false, error: "Google declined calendar creation. Contact support before trying again." };
      return { ok: false, error: "Google declined calendar creation. Check your permissions and try again." };
    }
    return { ok: false, error: "Couldn't confirm calendar creation. Check again shortly." };
  }
  const post = await findCalendarsByDescriptionToken(token.accessToken, attemptToken);
  if (post.ok && post.calendarIds.length > 1) {
    await markDedicatedProvisioningAmbiguous(studio.id, practitioner.id);
    return { ok: false, error: "Multiple Hone calendars were found. This connection needs attention." };
  }
  const adoptId = post.ok && post.calendarIds.length === 1 ? post.calendarIds[0] : created.id;
  const saved = await setDedicatedCalendarDestination(studio.id, practitioner.id, {
    calendarId: adoptId,
    displayName: DEDICATED_CALENDAR_NAME,
  });
  if (!saved.ok) {
    return { ok: false, error: "Created the calendar but couldn't save it. Please try again." };
  }
  if (!(await designateStudioCalendarOwner(studio.id, practitioner.id))) return { ok: false, error: OWNER_SAVE_ERROR };
  revalidatePath(safeReturnPath(returnPath));
  return { ok: true };
}

export async function listOwnedCalendarsAction(): Promise<CalendarsResult> {
  const ctx = await requireOwnerConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  const token = await mintAccessToken(studio.id, practitioner.id);
  if (!token.ok) return { ok: false, error: token.error, reconnectRequired: token.reconnectRequired };
  const list = await fetchCalendarList(token.accessToken);
  if (!list.ok) return { ok: false, error: "Couldn't load your Google calendars." };
  const owned = list.calendars.filter((c) => c.accessRole === "owner");
  return { ok: true, calendars: owned };
}

export async function selectOwnedCalendarAction(
  calendarId: string,
  returnPath?: string,
): Promise<SimpleResult> {
  const ctx = await requireOwnerConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  if (typeof calendarId !== "string" || !calendarId) {
    return { ok: false, error: "Choose a calendar." };
  }
  const existing = await getOwnConnectionMetadata(studio.id, practitioner.id);
  if (!existing || existing.connectionStatus !== "connected") {
    return { ok: false, error: "Connect your Google account first." };
  }
  if (existing.destinationMode !== "existing_owned") {
    return { ok: false, error: "Choose the existing-calendar destination first." };
  }
  if (!hasRequiredEventScopes("existing_owned", existing.grantedScopes)) {
    return { ok: false, error: "Grant calendar permission before selecting a calendar." };
  }

  const token = await mintAccessToken(studio.id, practitioner.id);
  if (!token.ok) return { ok: false, error: token.error };
  const list = await fetchCalendarList(token.accessToken);
  if (!list.ok) return { ok: false, error: "Couldn't load your Google calendars." };
  const entry = list.calendars.find((c) => c.id === calendarId && c.accessRole === "owner");
  if (!entry) {
    return { ok: false, error: "Choose a calendar you own." };
  }

  const saved = await setOwnedCalendarDestination(studio.id, practitioner.id, {
    calendarId,
    displayName: entry.summary,
  });
  if (!saved.ok) return { ok: false, error: "Couldn't save the calendar. Please try again." };
  if (!(await designateStudioCalendarOwner(studio.id, practitioner.id))) return { ok: false, error: OWNER_SAVE_ERROR };
  revalidatePath(safeReturnPath(returnPath));
  return { ok: true };
}

export async function disconnectGoogleCalendarAction(
  returnPath?: string,
): Promise<SimpleResult> {
  const ctx = await requireConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  const ciphertext = await getRefreshTokenCiphertext(studio.id, practitioner.id);
  if (ciphertext) {
    const dec = decryptGoogleSecret(ciphertext);
    if (dec.ok) {
      await revokeToken(dec.secret);
    }
  }
  try {
    await disconnectConnection(studio.id, practitioner.id);
  } catch (e) {
    if (!(e instanceof ConnectionWriteError)) throw e;
    console.error(`google_calendar_error:disconnect:${e.step}`);
    return { ok: false, error: "Couldn't disconnect Google Calendar. Please try again." };
  }
  revalidatePath(safeReturnPath(returnPath));
  return { ok: true };
}

export async function listWritableCalendarsAction(): Promise<CalendarsResult> {
  const ctx = await requireConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  const token = await mintAccessToken(studio.id, practitioner.id);
  if (!token.ok) return { ok: false, error: token.error, reconnectRequired: token.reconnectRequired };
  const list = await fetchCalendarList(token.accessToken);
  if (!list.ok) return { ok: false, error: "Couldn't load your Google calendars." };
  return { ok: true, calendars: list.calendars };
}

export async function selectWriteCalendarAction(formData: FormData): Promise<SimpleResult> {
  const ctx = await requireConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;

  const calendarId = formData.get("calendar_id");
  if (typeof calendarId !== "string" || !calendarId) {
    return { ok: false, error: "Choose a calendar." };
  }

  const list = await listWritableCalendarsAction();
  if (!list.ok) return { ok: false, error: list.error };
  const allowed = list.calendars.some((c) => c.id === calendarId);
  if (!allowed) {
    return { ok: false, error: "That calendar isn't available on your connected account." };
  }

  try {
    await setWriteCalendar(studio.id, practitioner.id, calendarId);
  } catch (e) {
    if (!(e instanceof ConnectionWriteError)) throw e;
    console.error(`google_calendar_error:select_write_calendar:${e.step}`);
    return { ok: false, error: "Couldn't save your calendar choice. Please try again." };
  }
  revalidatePath("/settings/profile");
  return { ok: true };
}

export async function designateSelfAsCalendarOwnerAction(): Promise<SimpleResult> {
  const ctx = await requireOwnerConnectionContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { practitioner, studio } = ctx;
  const existing = await getOwnConnectionMetadata(studio.id, practitioner.id);
  if (!existing || existing.connectionStatus !== "connected") {
    return { ok: false, error: "Connect your Google account first." };
  }
  if (!(await designateStudioCalendarOwner(studio.id, practitioner.id))) return { ok: false, error: OWNER_SAVE_ERROR };
  revalidatePath("/settings/profile");
  return { ok: true };
}
