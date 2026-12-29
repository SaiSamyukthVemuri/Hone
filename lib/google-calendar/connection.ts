import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { ConnectionWriteError } from "./store-write-error";
import { deriveConnectionReadiness, type ConnectionReadiness } from "./readiness";
import type { CalendarDestinationMode } from "./destination-scopes";

export type ConnectionMetadata = {
  id: string;
  connectionStatus: "disconnected" | "connected" | "reconnect_required" | "revoked" | "error";
  googleAccountEmail: string | null;
  writeCalendarId: string | null;
  grantedScopes: string[];
  isStudioCalendarOwner: boolean;
  lastSuccessfulAuthAt: string | null;
  lastErrorCode: string | null;
  tokenExpiresAt: string | null;
  destinationMode: string | null;
  selectedCalendarDisplayName: string | null;
  appCreatedCalendarId: string | null;
  destinationConfiguredAt: string | null;
  destinationOwnershipValidatedAt: string | null;
  provisioningAttemptToken: string | null;
  provisioningStartedAt: string | null;
  provisioningAmbiguousAt: string | null;
};

const METADATA_COLUMNS =
  "id, connection_status, google_account_email, write_calendar_id, granted_scopes, is_studio_calendar_owner, last_successful_auth_at, last_error_code, token_expires_at, destination_mode, selected_calendar_display_name, app_created_calendar_id, destination_configured_at, destination_ownership_validated_at, destination_provisioning_attempt_token, destination_provisioning_started_at, destination_provisioning_ambiguous_at";

function toMetadata(row: Record<string, unknown>): ConnectionMetadata {
  return {
    id: row.id as string,
    connectionStatus: row.connection_status as ConnectionMetadata["connectionStatus"],
    googleAccountEmail: (row.google_account_email as string | null) ?? null,
    writeCalendarId: (row.write_calendar_id as string | null) ?? null,
    grantedScopes: (row.granted_scopes as string[] | null) ?? [],
    isStudioCalendarOwner: row.is_studio_calendar_owner === true,
    lastSuccessfulAuthAt: (row.last_successful_auth_at as string | null) ?? null,
    lastErrorCode: (row.last_error_code as string | null) ?? null,
    tokenExpiresAt: (row.token_expires_at as string | null) ?? null,
    destinationMode: (row.destination_mode as string | null) ?? null,
    selectedCalendarDisplayName: (row.selected_calendar_display_name as string | null) ?? null,
    appCreatedCalendarId: (row.app_created_calendar_id as string | null) ?? null,
    destinationConfiguredAt: (row.destination_configured_at as string | null) ?? null,
    destinationOwnershipValidatedAt: (row.destination_ownership_validated_at as string | null) ?? null,
    provisioningAttemptToken: (row.destination_provisioning_attempt_token as string | null) ?? null,
    provisioningStartedAt: (row.destination_provisioning_started_at as string | null) ?? null,
    provisioningAmbiguousAt: (row.destination_provisioning_ambiguous_at as string | null) ?? null,
  };
}

export async function getOwnConnectionMetadata(
  studioId: string,
  practitionerId: string,
): Promise<ConnectionMetadata | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("calendar_connections")
    .select(METADATA_COLUMNS)
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .maybeSingle();
  if (error || !data) return null;
  return toMetadata(data);
}

export async function getRefreshTokenCiphertext(
  studioId: string,
  practitionerId: string,
): Promise<string | null> {
  const admin = createAdminClient();
  const { data: conn } = await admin
    .from("calendar_connections")
    .select("id")
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .maybeSingle();
  if (!conn) return null;
  const { data: secret } = await admin
    .from("calendar_connection_secrets")
    .select("encrypted_refresh_token")
    .eq("connection_id", conn.id as string)
    .eq("studio_id", studioId)
    .maybeSingle();
  return (secret?.encrypted_refresh_token as string | null) ?? null;
}

export async function getConnectionAccountId(
  studioId: string,
  practitionerId: string,
): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("calendar_connections")
    .select("google_account_id")
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .maybeSingle();
  return (data?.google_account_id as string | null) ?? null;
}

export async function getOwnConnectionReadiness(
  studioId: string,
  practitionerId: string,
): Promise<{ metadata: ConnectionMetadata | null; readiness: ConnectionReadiness }> {
  const metadata = await getOwnConnectionMetadata(studioId, practitionerId);
  if (!metadata) return { metadata: null, readiness: "disconnected" };
  const ciphertext = await getRefreshTokenCiphertext(studioId, practitionerId);
  const readiness = deriveConnectionReadiness({
    connectionStatus: metadata.connectionStatus,
    grantedScopes: metadata.grantedScopes,
    hasUsableRefreshToken: !!ciphertext,
    isStudioCalendarOwner: metadata.isStudioCalendarOwner,
    writeCalendarId: metadata.writeCalendarId,
    destinationMode: metadata.destinationMode,
    appCreatedCalendarId: metadata.appCreatedCalendarId,
    destinationOwnershipValidatedAt: metadata.destinationOwnershipValidatedAt,
    provisioningAmbiguousAt: metadata.provisioningAmbiguousAt,
  });
  return { metadata, readiness };
}

export type PersistResult =
  | { ok: true; connectionId: string }
  | { ok: false; reason: string };

export async function persistConnectedFromCallback(input: {
  studioId: string;
  practitionerId: string;
  googleAccountId: string;
  googleAccountEmail: string | null;
  grantedScopes: string[];
  tokenExpiresAt: string;
  writeCalendarId: string | null;
  encryptedRefreshToken: string | null;
  refreshTokenLast4: string | null;
  encryptionKeyVersion: number;
}): Promise<PersistResult> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();

  let healthy = true;
  if (!input.encryptedRefreshToken) {
    const { data: prior, error: priorError } = await admin
      .from("calendar_connections")
      .select("id")
      .eq("practitioner_id", input.practitionerId)
      .maybeSingle();
    if (priorError) {
      console.error("google_calendar_error:oauth_persist:read_connection");
      return { ok: false, reason: "connection_read_failed" };
    }
    let hasToken = false;
    if (prior?.id) {
      const { data: existing, error: secretReadError } = await admin
        .from("calendar_connection_secrets")
        .select("encrypted_refresh_token")
        .eq("connection_id", prior.id as string)
        .maybeSingle();
      if (secretReadError) {
        console.error("google_calendar_error:oauth_persist:read_secret");
        return { ok: false, reason: "secret_read_failed" };
      }
      hasToken = Boolean(existing?.encrypted_refresh_token);
    }
    healthy = hasToken;
  }

  const { data: conn, error: upsertError } = await admin
    .from("calendar_connections")
    .upsert(
      {
        studio_id: input.studioId,
        practitioner_id: input.practitionerId,
        provider: "google",
        google_account_id: input.googleAccountId,
        google_account_email: input.googleAccountEmail,
        write_calendar_id: input.writeCalendarId,
        connection_status: healthy ? "connected" : "reconnect_required",
        granted_scopes: input.grantedScopes,
        token_expires_at: input.tokenExpiresAt,
        last_successful_auth_at: nowIso,
        last_error_code: healthy ? null : "no_refresh_token",
        last_error_at: healthy ? null : nowIso,
        disconnected_at: null,
        updated_at: nowIso,
      },
      { onConflict: "practitioner_id" },
    )
    .select("id")
    .maybeSingle();
  if (upsertError || !conn) return { ok: false, reason: "connection_upsert_failed" };
  const connectionId = conn.id as string;

  if (input.encryptedRefreshToken) {
    const { error: secretError } = await admin.from("calendar_connection_secrets").upsert(
      {
        connection_id: connectionId,
        studio_id: input.studioId,
        encrypted_refresh_token: input.encryptedRefreshToken,
        refresh_token_last4: input.refreshTokenLast4,
        encryption_key_version: input.encryptionKeyVersion,
        updated_at: nowIso,
      },
      { onConflict: "connection_id" },
    );
    if (secretError) {
      console.error("google_calendar_error:oauth_persist:store_secret");
      const { error: demoteError } = await admin
        .from("calendar_connections")
        .update({
          connection_status: "reconnect_required",
          last_error_code: "secret_store_failed",
          last_error_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", connectionId);
      if (demoteError) console.error("google_calendar_error:oauth_persist:demote_after_secret_failure");
      return { ok: false, reason: "secret_upsert_failed" };
    }
    return { ok: true, connectionId };
  }

  return healthy ? { ok: true, connectionId } : { ok: false, reason: "no_refresh_token" };
}

export async function storeRotatedRefreshToken(input: {
  connectionId: string;
  studioId: string;
  encryptedRefreshToken: string;
  refreshTokenLast4: string;
  encryptionKeyVersion: number;
}): Promise<void> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("calendar_connection_secrets")
    .update({
      encrypted_refresh_token: input.encryptedRefreshToken,
      refresh_token_last4: input.refreshTokenLast4,
      encryption_key_version: input.encryptionKeyVersion,
      updated_at: new Date().toISOString(),
    })
    .eq("connection_id", input.connectionId)
    .eq("studio_id", input.studioId)
    .select("connection_id");
  if (error) throw new ConnectionWriteError("store_rotated_token");
  if (!data || data.length === 0) throw new ConnectionWriteError("store_rotated_token_no_row");
}

export async function markReconnectRequired(
  studioId: string,
  practitionerId: string,
  code: string,
): Promise<void> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { error } = await admin
    .from("calendar_connections")
    .update({
      connection_status: "reconnect_required",
      last_error_code: code.slice(0, 64),
      last_error_at: nowIso,
      updated_at: nowIso,
    })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId);
  if (error) throw new ConnectionWriteError("mark_reconnect_required");
}

export async function disconnectConnection(
  studioId: string,
  practitionerId: string,
): Promise<void> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { data: conn } = await admin
    .from("calendar_connections")
    .select("id")
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .maybeSingle();
  if (!conn) return;
  const { error: delErr } = await admin
    .from("calendar_connection_secrets")
    .delete()
    .eq("connection_id", conn.id as string)
    .eq("studio_id", studioId);
  if (delErr) throw new ConnectionWriteError("disconnect_delete_secret");
  const { error: updErr } = await admin
    .from("calendar_connections")
    .update({
      connection_status: "disconnected",
      disconnected_at: nowIso,
      is_studio_calendar_owner: false,
      updated_at: nowIso,
    })
    .eq("id", conn.id as string);
  if (updErr) throw new ConnectionWriteError("disconnect_mark_disconnected");
}

export async function setWriteCalendar(
  studioId: string,
  practitionerId: string,
  calendarId: string,
): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("calendar_connections")
    .update({ write_calendar_id: calendarId, updated_at: new Date().toISOString() })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId);
  if (error) throw new ConnectionWriteError("set_write_calendar");
}

export async function setDestinationMode(
  studioId: string,
  practitionerId: string,
  mode: CalendarDestinationMode,
): Promise<PersistResult> {
  const admin = createAdminClient();
  const { data: conn } = await admin
    .from("calendar_connections")
    .select("id, destination_mode")
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .maybeSingle();
  if (!conn) return { ok: false, reason: "connection_not_found" };
  const connectionId = conn.id as string;
  const current = conn.destination_mode as string | null;
  if (current === mode) return { ok: true, connectionId };
  if (current !== null) return { ok: false, reason: "destination_switching_unsupported" };

  const { data: saved, error } = await admin
    .from("calendar_connections")
    .update({
      destination_mode: mode,
      write_calendar_id: null,
      selected_calendar_display_name: null,
      app_created_calendar_id: null,
      destination_ownership_validated_at: null,
      destination_configured_at: null,
      destination_provisioning_attempt_token: null,
      destination_provisioning_started_at: null,
      destination_provisioning_ambiguous_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", connectionId)
    .eq("connection_status", "connected")
    .is("destination_mode", null)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, reason: "destination_mode_update_failed" };
  if (!saved) {
    const winner = await getOwnConnectionMetadata(studioId, practitionerId);
    if (winner?.id !== connectionId || winner.connectionStatus !== "connected" || winner.destinationMode !== mode) {
      return { ok: false, reason: "destination_mode_update_failed" };
    }
  }
  return { ok: true, connectionId };
}

export type ProvisioningAttemptResult =
  | { ok: true; connectionId: string; attemptToken: string }
  | { ok: false; reason: string };

export async function beginDedicatedProvisioningAttempt(
  studioId: string,
  practitionerId: string,
  attemptToken: string,
): Promise<ProvisioningAttemptResult> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { data: conn, error } = await admin
    .from("calendar_connections")
    .update({
      destination_provisioning_attempt_token: attemptToken,
      destination_provisioning_started_at: nowIso,
      updated_at: nowIso,
    })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .eq("destination_mode", "dedicated_app_created")
    .eq("connection_status", "connected")
    .is("app_created_calendar_id", null)
    .is("destination_provisioning_ambiguous_at", null)
    .is("destination_provisioning_attempt_token", null)
    .select("id")
    .maybeSingle();
  if (error || !conn) return { ok: false, reason: "begin_provisioning_failed" };
  return { ok: true, connectionId: conn.id as string, attemptToken };
}

export async function releaseRefusedCalendarAttempt(
  studioId: string,
  practitionerId: string,
  attemptToken: string,
): Promise<boolean> {
  const admin = createAdminClient();
  const { data, error } = await admin.from("calendar_connections")
    .update({
      destination_provisioning_attempt_token: null,
      destination_provisioning_started_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .eq("destination_mode", "dedicated_app_created")
    .eq("destination_provisioning_attempt_token", attemptToken)
    .is("app_created_calendar_id", null)
    .is("destination_provisioning_ambiguous_at", null)
    .select("id")
    .maybeSingle();
  return !error && Boolean(data);
}

export async function setDedicatedCalendarDestination(
  studioId: string,
  practitionerId: string,
  input: { calendarId: string; displayName: string },
): Promise<PersistResult> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { data: conn, error } = await admin
    .from("calendar_connections")
    .update({
      app_created_calendar_id: input.calendarId,
      write_calendar_id: input.calendarId,
      selected_calendar_display_name: input.displayName,
      destination_ownership_validated_at: null,
      destination_configured_at: nowIso,
      updated_at: nowIso,
    })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .eq("destination_mode", "dedicated_app_created")
    .eq("connection_status", "connected")
    .is("destination_provisioning_ambiguous_at", null)
    .select("id")
    .maybeSingle();
  if (error || !conn) return { ok: false, reason: "dedicated_destination_update_failed" };
  return { ok: true, connectionId: conn.id as string };
}

export async function markDedicatedProvisioningAmbiguous(
  studioId: string,
  practitionerId: string,
): Promise<PersistResult> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { data: conn, error } = await admin
    .from("calendar_connections")
    .update({
      destination_provisioning_ambiguous_at: nowIso,
      last_error_code: "provisioning_ambiguous",
      last_error_at: nowIso,
      updated_at: nowIso,
    })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .eq("destination_mode", "dedicated_app_created")
    .is("app_created_calendar_id", null)
    .select("id")
    .maybeSingle();
  if (error || !conn) return { ok: false, reason: "mark_ambiguous_failed" };
  return { ok: true, connectionId: conn.id as string };
}

export async function setOwnedCalendarDestination(
  studioId: string,
  practitionerId: string,
  input: { calendarId: string; displayName: string },
): Promise<PersistResult> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { data: conn, error } = await admin
    .from("calendar_connections")
    .update({
      write_calendar_id: input.calendarId,
      selected_calendar_display_name: input.displayName,
      app_created_calendar_id: null,
      destination_ownership_validated_at: nowIso,
      destination_configured_at: nowIso,
      updated_at: nowIso,
    })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId)
    .eq("destination_mode", "existing_owned")
    .select("id")
    .maybeSingle();
  if (error || !conn) return { ok: false, reason: "owned_destination_update_failed" };
  return { ok: true, connectionId: conn.id as string };
}

export async function designateStudioCalendarOwner(
  studioId: string,
  practitionerId: string,
): Promise<boolean> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { error: clearError } = await admin
    .from("calendar_connections")
    .update({ is_studio_calendar_owner: false, updated_at: nowIso })
    .eq("studio_id", studioId)
    .neq("practitioner_id", practitionerId);
  if (clearError) {
    console.error("google_calendar_error:designate_owner:clear_others");
    return false;
  }
  const { error: setError } = await admin
    .from("calendar_connections")
    .update({ is_studio_calendar_owner: true, updated_at: nowIso })
    .eq("studio_id", studioId)
    .eq("practitioner_id", practitionerId);
  if (setError) {
    console.error("google_calendar_error:designate_owner:set_owner");
    return false;
  }
  return true;
}
