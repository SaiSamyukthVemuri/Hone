import type { SupabaseClient } from "@supabase/supabase-js";

export const SHARED_NUMBER_CONSENT_VERSION = "sms_sender_owner_consent_v4";
export const SHARED_NUMBER_CONSENT_WORDING = {
  sharedNumber:
    "My studio's texts leave from Hone's shared Canadian number, which other studios also use, and each text names my studio. They go to Canadian mobile numbers only. When a client replies STOP, texts from every studio on this number stop for that client. Hone reviews my request before any text is sent, and sends no test text.",
  clientsOptIn:
    "My studio is the sender of these texts. Hone sends them only to clients who agreed to them with my studio (on my booking form, on my waitlist form, or in a record I make of consent given outside Hone), only for appointments and waitlist, and never marketing. Hone stops them when a client replies STOP.",
} as const;

export type SharedNumberState =
  | { kind: "not_requested" }
  | { kind: "awaiting_approval"; requestedAt: string }
  | { kind: "declined"; reason: string | null }
  | { kind: "approved" }
  | { kind: "unreadable" };

export type SharedNumberRequestRecord = { state: SharedNumberState; requestId: string | null };

const UNREADABLE: SharedNumberRequestRecord = { state: { kind: "unreadable" }, requestId: null };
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
    if (error) return commandAbsent(error, "studio_sms_shared_number_state") ? NOT_REQUESTED : UNREADABLE;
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

// Security: Hone's command, never an owner's; the only app caller is the synthetic Kappa simulator.
export async function decideSharedNumberRequest(
  admin: SupabaseClient,
  input: SharedNumberDecision & { requestId: string; decidedBy: string },
): Promise<(typeof DECISION_RESULTS)[number] | "failed"> {
  try {
    const { data, error } = await admin.rpc("decide_studio_sms_shared_number", {
      p_request_id: input.requestId,
      p_decision: input.decision,
      p_decided_by: input.decidedBy,
      p_reason: input.decision === "declined" ? input.reason : null,
    });
    return error ? "failed" : known(DECISION_RESULTS, data);
  } catch {
    return "failed";
  }
}
