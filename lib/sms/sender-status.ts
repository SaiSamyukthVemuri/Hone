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
  provider_error_unspecified: "support",
  finalize_failed: "retry",
  finalize_conflict: "support",
  lease_lost: "retry",
};

export type SenderRead =
  | { ok: true; sender: StudioSmsSenderState | null }
  | { ok: false };

export type SenderStatusView = {
  status: SenderStatus | null;
  tone: "none" | "working" | "live" | "attention" | "retired" | "unknown";
  headline: string;
  detail: string;
  phoneNumber: string | null;
  recovery: RecoveryRoute;
  errorCode: string | null;
  lastTestOkAt: string | null;
};

export type SenderApproval = "approved" | "pending" | "rejected" | "suspended" | "unknown";

export function senderApproval(
  resolution: StudioSenderResolution,
  phoneNumber: string | null,
  campaignStatus: string | null = null,
): SenderApproval {
  if (resolution.ok && resolution.source === "studio") return phoneNumber !== null && resolution.senderE164 === phoneNumber ? "approved" : "unknown";
  if (!resolution.ok && resolution.reason !== "no_active_sender") return "unknown";
  if (campaignStatus === "failed") return "rejected";
  if (campaignStatus === "suspended") return "suspended";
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

const ACTIVE_COPY: Record<SenderApproval, { headline: string; detail: string }> = {
  approved: {
    headline: "Sender approved",
    detail: "This studio has its own number. It passed a send test and the carrier has approved it, so texts to clients leave from it.",
  },
  pending: {
    headline: "Waiting for carrier approval",
    detail: "This number passed a send test. Texts to clients start once the carrier approves it; until then this studio sends none.",
  },
  rejected: {
    headline: "Carrier registration not approved",
    detail:
      "The carrier did not approve this number's texting registration, so this studio sends no texts. Contact Hone support to correct the registration.",
  },
  suspended: {
    headline: "Texting suspended by the carrier",
    detail:
      "The carrier suspended this number's texting registration, so this studio sends no texts. Contact Hone support to have it reviewed.",
  },
  unknown: {
    headline: "Number set up",
    detail: "This number passed a send test. Its carrier approval could not be read just now, so Hone makes no claim that texts are going out.",
  },
};

export function presentSenderStatus(read: SenderRead, approval: SenderApproval = "unknown"): SenderStatusView {
  if (!read.ok) {
    return {
      status: null,
      tone: "unknown",
      headline: "Sender status unavailable",
      detail:
        "Hone could not read this studio's SMS sender just now. Try again in a moment.",
      phoneNumber: null,
      recovery: "none",
      errorCode: null,
      lastTestOkAt: null,
    };
  }

  const row = read.sender;
  if (!row) {
    return {
      status: null,
      tone: "none",
      headline: "No sender configured",
      detail:
        "This studio has no SMS sender of its own. This studio sends no texts until it has an approved number.",
      phoneNumber: null,
      recovery: "none",
      errorCode: null,
      lastTestOkAt: null,
    };
  }

  const errorCode = row.last_error_code;
  const recoveryFromError: RecoveryRoute = errorCode
    ? (RECOVERY_ROUTE_BY_ERROR_CODE[errorCode] ?? "support")
    : "support";

  switch (row.status) {
    case "off":
      return {
        status: row.status,
        tone: "none",
        headline: "No sender configured",
        detail:
          "This studio has no SMS sender of its own. This studio sends no texts until it has an approved number.",
        phoneNumber: null,
        recovery: "none",
        errorCode: null,
        lastTestOkAt: null,
      };
    case "selecting":
      return {
        status: row.status,
        tone: "working",
        headline: "Choosing a number",
        detail: "A number has been requested and is not yet reserved.",
        phoneNumber: null,
        recovery: "none",
        errorCode: null,
        lastTestOkAt: null,
      };
    case "provisioning":
      return {
        status: row.status,
        tone: "working",
        headline: "Setting up the sender",
        detail:
          "The number is being set up and tested. It cannot send until that finishes.",
        phoneNumber: row.phone_number,
        recovery: "none",
        errorCode: null,
        lastTestOkAt: null,
      };
    case "active":
      return {
        status: row.status,
        tone: "live",
        headline: ACTIVE_COPY[approval].headline,
        detail: ACTIVE_COPY[approval].detail,
        phoneNumber: row.phone_number,
        recovery: approval === "rejected" || approval === "suspended" ? "support" : "none",
        errorCode: null,
        lastTestOkAt: row.last_test_ok_at,
      };
    case "suspended":
      return {
        status: row.status,
        tone: "attention",
        headline: "Sender suspended",
        detail:
          "This studio's number is not sending. Outbound messages will not leave from it.",
        phoneNumber: row.phone_number,
        recovery: "operator_decision",
        errorCode,
        lastTestOkAt: row.last_test_ok_at,
      };
    case "error":
      return {
        status: row.status,
        tone: "attention",
        headline: "Setup did not finish",
        detail: detailForError(recoveryFromError),
        phoneNumber: row.phone_number,
        recovery: recoveryFromError,
        errorCode,
        lastTestOkAt: row.last_test_ok_at,
      };
    case "releasing":
      return row.phone_number
        ? {
            status: row.status,
            tone: "working",
            headline: "Releasing the number",
            detail: "This number is being given up and will not be used again.",
            phoneNumber: row.phone_number,
            recovery: "none",
            errorCode: null,
            lastTestOkAt: null,
          }
        : {
            status: row.status,
            tone: "working",
            headline: "Closing sender setup",
            detail: "This studio's sender setup is being closed.",
            phoneNumber: null,
            recovery: "none",
            errorCode: null,
            lastTestOkAt: null,
          };
    case "released":
      return row.phone_number
        ? {
            status: row.status,
            tone: "retired",
            headline: "Number released",
            detail:
              "This number was given up and is never reused. This studio sends no texts until it has an approved number.",
            phoneNumber: row.phone_number,
            recovery: "none",
            errorCode: null,
            lastTestOkAt: null,
          }
        : {
            status: row.status,
            tone: "retired",
            headline: "Sender setup closed",
            detail:
              "This studio's previous sender setup was closed. This studio sends no texts until it has an approved number.",
            phoneNumber: null,
            recovery: "none",
            errorCode: null,
            lastTestOkAt: null,
          };
  }
}

function detailForError(route: RecoveryRoute): string {
  switch (route) {
    case "retry":
      return "Setup stopped part-way and can be attempted again.";
    case "operator_decision":
      return "The phone number or messaging service did not match what Hone expected. Resolving this is a setup decision, not a retry.";
    case "release_only":
      return "This attempt cannot continue. The number can only be given up.";
    case "support":
    case "none":
      return "Setup stopped and cannot be continued from this screen.";
  }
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
