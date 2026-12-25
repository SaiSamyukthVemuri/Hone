import type { SupabaseClient } from "@supabase/supabase-js";
import { recordedConsent } from "./setup-consent";
import { sharedNumberTakesStudios } from "./shared-number-account";

const CONSENT = recordedConsent("shared");
export const SHARED_NUMBER_CONSENT_VERSION = CONSENT.version;
export const SHARED_NUMBER_CONSENT_WORDING = { sharedNumber: CONSENT.second, clientsOptIn: CONSENT.clientsOptIn };

export type SharedNumberState =
  | { kind: "not_available" }
  | { kind: "not_requested" }
  | { kind: "awaiting_approval"; requestedAt: string }
  | { kind: "declined"; reason: string | null }
  | { kind: "approved" }
  | { kind: "unreadable" };

export type SharedNumberRequestRecord = { state: SharedNumberState; requestId: string | null };

const UNREADABLE: SharedNumberRequestRecord = { state: { kind: "unreadable" }, requestId: null };
const NOT_AVAILABLE: SharedNumberRequestRecord = { state: { kind: "not_available" }, requestId: null };
const NOT_REQUESTED: SharedNumberRequestRecord = { state: { kind: "not_requested" }, requestId: null };
const text = (value: unknown): string => (typeof value === "string" ? value : "");

// Security: only this named command missing reads as not applied; every other error stays an error.
function commandAbsent(error: unknown, command: string): boolean {
  const { code, message, hint } = (error ?? {}) as { code?: unknown; message?: unknown; hint?: unknown };
  const named = `public.${command}(`;
  return text(code) === "PGRST202" && text(message).includes(named) && !text(hint).includes(named);
}

function parseRecord(data: unknown): SharedNumberRequestRecord {
  if (!data || typeof data !== "object") return UNREADABLE;
  const row = data as { state?: unknown; request_id?: unknown; requested_at?: unknown; reason?: unknown };
  if (row.state === "not_requested") return NOT_REQUESTED;
  if (typeof row.request_id !== "string" || typeof row.requested_at !== "string") return UNREADABLE;
  const requestId = row.request_id;
  switch (row.state) {
    case "awaiting_approval":
      return { state: { kind: "awaiting_approval", requestedAt: row.requested_at }, requestId };
    case "declined":
      return { state: { kind: "declined", reason: text(row.reason) || null }, requestId };
    case "approved":
      return { state: { kind: "approved" }, requestId };
    default:
      return UNREADABLE;
  }
}

export async function readSharedNumberRequest(admin: SupabaseClient, studioId: string): Promise<SharedNumberRequestRecord> {
  try {
    const { data, error } = await admin.rpc("studio_sms_shared_number_state", { p_studio_id: studioId });
    if (error) return commandAbsent(error, "studio_sms_shared_number_state") ? NOT_AVAILABLE : UNREADABLE;
    return parseRecord(data);
  } catch {
    return UNREADABLE;
  }
}

export async function readSharedNumberSetup(admin: SupabaseClient, studioId: string): Promise<SharedNumberState> {
  return (await readSharedNumberRequest(admin, studioId)).state;
}

const REQUEST_RESULTS = [
  "requested", "already_requested", "already_approved", "not_owner", "not_canadian", "has_own_number", "not_accepted", "invalid_input",
] as const;
export type SharedNumberRequestResult = (typeof REQUEST_RESULTS)[number] | "not_available" | "failed";

const known = <T extends string>(values: ReadonlyArray<T>, data: unknown): T | "failed" => values.find((value) => value === data) ?? "failed";

export async function requestSharedNumber(
  admin: SupabaseClient,
  input: { studioId: string; ownerUserId: string; displayName: string; helpContact: string; acceptedSharedNumber: boolean; acceptedClientsOptIn: boolean },
): Promise<SharedNumberRequestResult> {
  try {
    const { data, error } = await admin.rpc("request_studio_sms_shared_number", {
      p_studio_id: input.studioId,
      p_owner_user_id: input.ownerUserId,
      p_consent_version: SHARED_NUMBER_CONSENT_VERSION,
      p_text_shared_number: SHARED_NUMBER_CONSENT_WORDING.sharedNumber,
      p_text_clients_opt_in: SHARED_NUMBER_CONSENT_WORDING.clientsOptIn,
      p_accepted_shared_number: input.acceptedSharedNumber,
      p_accepted_clients_opt_in: input.acceptedClientsOptIn,
      p_sms_display_name: input.displayName,
      p_help_contact: input.helpContact,
    });
    if (error) return commandAbsent(error, "request_studio_sms_shared_number") ? "not_available" : "failed";
    return known(REQUEST_RESULTS, data);
  } catch {
    return "failed";
  }
}

export type SharedNumberDecision = { decision: "approved" } | { decision: "declined"; reason: string };
const DECISION_RESULTS = ["approved", "declined", "unchanged", "already_decided", "not_found", "not_canadian", "invalid_input"] as const;

export type SharedNumberDecisionResult = (typeof DECISION_RESULTS)[number] | "no_shared_number" | "not_available" | "failed";

// Security: Hone's command, never an owner's; only Admin and the Kappa simulator call it.
export async function decideSharedNumberRequest(
  admin: SupabaseClient,
  input: SharedNumberDecision & { requestId: string; decidedBy: string },
): Promise<SharedNumberDecisionResult> {
  if (input.decision === "approved" && !sharedNumberTakesStudios()) return "no_shared_number";
  try {
    const { data, error } = await admin.rpc("decide_studio_sms_shared_number", {
      p_request_id: input.requestId,
      p_decision: input.decision,
      p_decided_by: input.decidedBy,
      p_reason: input.decision === "declined" ? input.reason : null,
    });
    if (error) return commandAbsent(error, "decide_studio_sms_shared_number") ? "not_available" : "failed";
    return known(DECISION_RESULTS, data);
  } catch {
    return "failed";
  }
}
