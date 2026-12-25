import type { SupabaseClient } from "@supabase/supabase-js";
import type { StudioSenderResolution } from "./studio-sender";


export const OWNER_READABLE_SENDER_COLUMNS = [
  "id",
  "studio_id",
  "provider",
  "status",
  "country",
  "requested_area_code",
  "phone_number",
  "provisioned_at",
  "last_test_ok_at",
  "last_error_code",
  "last_error_at",
  "released_at",
  "created_at",
  "updated_at",
] as const;

export const SENDER_STATUSES = [
  "off",
  "selecting",
  "provisioning",
  "awaiting_verification",
  "active",
  "suspended",
  "error",
  "releasing",
  "released",
] as const;

export type SenderStatus = (typeof SENDER_STATUSES)[number];

export type StudioSmsSenderState = {
  id: string;
  studio_id: string;
  provider: string;
  status: SenderStatus;
  country: string | null;
  requested_area_code: string | null;
  phone_number: string | null;
  provisioned_at: string | null;
  last_test_ok_at: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  released_at: string | null;
  created_at: string;
  updated_at: string;
};

export type RecoveryRoute =
  | "none"
  | "retry"
  | "operator_decision"
  | "release_only"
  | "support";

export const RECOVERY_ROUTE_BY_ERROR_CODE: Record<string, RecoveryRoute> = {
  provider_timeout: "retry",
  provider_network: "retry",
  provider_unavailable: "retry",
  provider_rate_limited: "retry",
  number_no_longer_available: "release_only",
  no_numbers_available: "retry",
  provider_not_configured: "support",
  provider_unauthorized: "support",
  provider_resource_mismatch: "operator_decision",
  provider_response_unparseable: "support",
  provider_rejected: "support",
  purchase_refused: "retry",
  provider_error_unspecified: "support",
  finalize_failed: "retry",
  finalize_conflict: "support",
  lease_lost: "retry",
  sender_account_mismatch: "support",
};

export type SenderRead =
  | { ok: true; sender: StudioSmsSenderState | null }
  | { ok: false };

export type SenderApproval = "approved" | "pending" | "not_filed" | "needs_changes" | "rejected" | "suspended" | "paused" | "unknown";

export type SenderTexting = "shared" | "none" | "paused";

export function senderTexting(resolution: StudioSenderResolution, paused = false, sendsAllowed = true): SenderTexting {
  if (paused) return "paused";
  return sendsAllowed && resolution.ok && resolution.source === "shared" ? "shared" : "none";
}

export function senderApproval(
  resolution: StudioSenderResolution,
  phoneNumber: string | null,
  campaignStatus: string | null = null,
  paused = false,
): SenderApproval {
  if (resolution.ok && resolution.source === "studio") return phoneNumber !== null && resolution.senderE164 === phoneNumber ? "approved" : "unknown";
  if (paused) return "paused";
  if (!resolution.ok && resolution.reason !== "no_active_sender") return "unknown";
  if (campaignStatus === "approved") return "approved";
  if (campaignStatus === "failed" || campaignStatus === "rejected") return "rejected";
  if (campaignStatus === "requires_information") return "needs_changes";
  if (campaignStatus === "suspended") return "suspended";
  if (campaignStatus === "not_filed") return "not_filed";
  return "pending";
}

const RECORDED_CAMPAIGN_STATUSES = new Set(["verified", "pending", "in_progress", "failed", "suspended", "unrecognized", "none"]);

export function campaignStatusForSender(state: unknown, phoneNumber: string | null): string | null {
  if (!phoneNumber || !state || typeof state !== "object") return null;
  const { senders, campaign_bindings: bindings } = state as { senders?: unknown; campaign_bindings?: unknown };
  if (!Array.isArray(senders) || !Array.isArray(bindings)) return null;
  const live = senders as Array<{ id?: unknown; status?: unknown; phone_number?: unknown }>;
  if (live.length !== 1 || live[0].status !== "active" || live[0].phone_number !== phoneNumber || typeof live[0].id !== "string") return null;
  const binding = (bindings as Array<{ sender_id?: unknown; phone_number?: unknown; campaign_status?: unknown }>).find(
    (b) => b.sender_id === live[0].id && b.phone_number === phoneNumber,
  );
  const status = binding?.campaign_status;
  return typeof status === "string" && RECORDED_CAMPAIGN_STATUSES.has(status) ? status : null;
}

const TOLL_FREE_E164 = /^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$/;

export function isTollFreeNumber(phoneNumber: string | null): boolean {
  return phoneNumber !== null && TOLL_FREE_E164.test(phoneNumber);
}

const RECORDED_VERIFICATION_STATUSES = new Set(["pending", "requires_information", "approved", "rejected", "suspended"]);

export type SenderVerification = { status: string; reason: string | null };

export function verificationForSender(state: unknown, phoneNumber: string | null): SenderVerification | null {
  if (!isTollFreeNumber(phoneNumber) || !state || typeof state !== "object") return null;
  const { senders, registrations } = state as { senders?: unknown; registrations?: unknown };
  if (!Array.isArray(senders) || !Array.isArray(registrations)) return null;
  const live = senders as Array<{ id?: unknown; status?: unknown; phone_number?: unknown }>;
  if (live.length !== 1 || (live[0].status !== "active" && live[0].status !== "awaiting_verification") || live[0].phone_number !== phoneNumber || typeof live[0].id !== "string") return null;
  const reg = (
    registrations as Array<{ sender_id?: unknown; phone_number?: unknown; kind?: unknown; status?: unknown; missing_information?: unknown; provider_reference?: unknown }>
  ).find((r) => r.sender_id === live[0].id && r.phone_number === phoneNumber && r.kind === "toll_free_verification");
  if (!reg || (reg.status === "pending" && reg.provider_reference == null)) return { status: "not_filed", reason: null };
  if (typeof reg.status !== "string" || !RECORDED_VERIFICATION_STATUSES.has(reg.status)) return null;
  return { status: reg.status, reason: typeof reg.missing_information === "string" ? reg.missing_information : null };
}

export async function readOwnStudioSmsSender(
  client: SupabaseClient,
  studioId: string,
): Promise<SenderRead> {
  const { data, error } = await client
    .from("studio_sms_senders")
    .select(OWNER_READABLE_SENDER_COLUMNS.join(", "))
    .eq("studio_id", studioId)
    .order("released_at", { ascending: false, nullsFirst: true })
    .limit(1)
    .maybeSingle();

  if (error) return { ok: false };
  return { ok: true, sender: (data as StudioSmsSenderState | null) ?? null };
}
