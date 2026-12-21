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

const SHARED_UNTIL_APPROVED = "Until it has an approved number of its own, its texts to clients leave from Hone's shared number.";
const NONE_UNTIL_APPROVED = "This studio sends no texts until it has an approved number. Email reminders still go out as usual.";
const PAUSED_BY_HONE = "Hone has paused this studio's texts, so it sends none until Hone resumes them. Contact Hone support to have it reviewed.";
const untilApproved = (texting: SenderTexting) =>
  texting === "shared" ? SHARED_UNTIL_APPROVED : texting === "paused" ? PAUSED_BY_HONE : NONE_UNTIL_APPROVED;

export const SENDER_VERIFICATION_LABEL = {
  required: "Verification required",
  waiting: "Waiting for approval",
  active: "Verified \u2014 texting active",
  action: "Action required",
} as const;

function tollFreeCopy(approval: SenderApproval, texting: SenderTexting): { headline: string; detail: string } | null {
  const until =
    texting === "shared"
      ? "until then texts to clients leave from Hone's shared number."
      : "until then this studio sends no texts, and email reminders still go out as usual.";
  switch (approval) {
    case "pending":
      return {
        headline: SENDER_VERIFICATION_LABEL.waiting,
        detail: `This number passed a send test. Texts to clients move to it once the carrier verifies it; ${until}`,
      };
    case "not_filed":
      return {
        headline: SENDER_VERIFICATION_LABEL.required,
        detail: `This number passed a send test, but no toll-free verification is on file for it, so it cannot text clients yet; ${until}`,
      };
    case "needs_changes":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: `The carrier asked for changes to this number's toll-free verification before it can text clients; ${until}`,
      };
    case "rejected":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: `The carrier did not approve this number's toll-free verification; ${until}`,
      };
    case "suspended":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: `The carrier suspended this number's toll-free verification; ${until} Contact Hone support to have it reviewed.`,
      };
    default:
      return null;
  }
}

function awaitingCopy(approval: SenderApproval, texting: SenderTexting): { headline: string; detail: string } {
  const until =
    texting === "shared"
      ? "Until then texts to clients leave from Hone's shared number."
      : texting === "paused"
        ? PAUSED_BY_HONE
        : "Until then this studio sends no texts, and email reminders still go out as usual.";
  switch (approval) {
    case "approved":
      return {
        headline: "Approved \u2014 texting starts shortly",
        detail: `The carrier approved this number. Texting starts automatically at Hone's next check while texting is turned on for this studio. ${until}`,
      };
    case "pending":
      return {
        headline: SENDER_VERIFICATION_LABEL.waiting,
        detail: `Hone holds this toll-free number for your studio, and the carrier is reviewing its toll-free verification. ${until}`,
      };
    case "needs_changes":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: `The carrier asked for changes to this number's toll-free verification. Correct the details it flagged (the codes below) and submit the verification again. ${until}`,
      };
    case "rejected":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: `The carrier did not approve this number's toll-free verification. Correct the details it flagged (the codes below) and submit the verification again, or contact Hone support for help. ${until}`,
      };
    case "suspended":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: `The carrier suspended this number's toll-free verification. ${until} Contact Hone support to have it reviewed.`,
      };
    case "not_filed":
      return {
        headline: SENDER_VERIFICATION_LABEL.required,
        detail: `Hone holds this toll-free number for your studio. It can text clients once its toll-free verification is submitted and approved. ${until}`,
      };
    default:
      return {
        headline: "Waiting for verification",
        detail: `Hone holds this toll-free number for your studio. Its verification could not be read just now. ${until}`,
      };
  }
}

function activeCopy(approval: SenderApproval, texting: SenderTexting): { headline: string; detail: string } {
  const shared = texting === "shared";
  switch (approval) {
    case "approved":
      return {
        headline: SENDER_VERIFICATION_LABEL.active,
        detail: "This studio has its own number. It passed a send test and the carrier has approved it, so texts to clients leave from it.",
      };
    case "pending":
      return {
        headline: SENDER_VERIFICATION_LABEL.waiting,
        detail: shared
          ? "This number passed a send test. Texts to clients move to it once the carrier approves it; until then they leave from Hone's shared number."
          : "This number passed a send test. Texts to clients start once the carrier approves it; until then this studio sends none, and email reminders still go out as usual.",
      };
    case "not_filed":
      return {
        headline: SENDER_VERIFICATION_LABEL.required,
        detail: shared
          ? "This number passed a send test, but its carrier registration has not been submitted, so it cannot text clients yet; until then texts leave from Hone's shared number."
          : "This number passed a send test, but its carrier registration has not been submitted, so it cannot text clients yet; until then this studio sends none, and email reminders still go out as usual.",
      };
    case "needs_changes":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: shared
          ? "The carrier asked for changes to this number's texting registration, so texts to clients keep leaving from Hone's shared number. Contact Hone support to correct the registration."
          : "The carrier asked for changes to this number's texting registration, so this studio sends no texts. Contact Hone support to correct the registration.",
      };
    case "rejected":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: shared
          ? "The carrier did not approve this number's texting registration, so texts to clients keep leaving from Hone's shared number. Contact Hone support to correct the registration."
          : "The carrier did not approve this number's texting registration, so this studio sends no texts. Contact Hone support to correct the registration.",
      };
    case "suspended":
      return {
        headline: SENDER_VERIFICATION_LABEL.action,
        detail: shared
          ? "The carrier suspended this number's texting registration, so texts to clients leave from Hone's shared number. Contact Hone support to have it reviewed."
          : "The carrier suspended this number's texting registration, so this studio sends no texts. Contact Hone support to have it reviewed.",
      };
    case "paused":
      return {
        headline: "Texting paused by Hone",
        detail: "Hone has paused this studio's texts, so it sends none until Hone resumes them. Contact Hone support to have it reviewed.",
      };
    case "unknown":
      return {
        headline: "Number set up",
        detail: "This number passed a send test. Its carrier approval could not be read just now, so Hone makes no claim that texts are going out.",
      };
  }
}

export function presentSenderStatus(
  read: SenderRead,
  approval: SenderApproval = "unknown",
  texting: SenderTexting = "none",
  reason: string | null = null,
): SenderStatusView {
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
        `This studio has no SMS sender of its own. ${untilApproved(texting)}`,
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
          `This studio has no SMS sender of its own. ${untilApproved(texting)}`,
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
    case "awaiting_verification": {
      const copy = awaitingCopy(approval, texting);
      return {
        status: row.status,
        tone: "working",
        headline: copy.headline,
        detail: copy.detail,
        phoneNumber: row.phone_number,
        recovery: approval === "rejected" || approval === "needs_changes" || approval === "suspended" ? "support" : "none",
        errorCode: approval === "rejected" || approval === "needs_changes" ? reason : null,
        lastTestOkAt: null,
      };
    }
    case "active": {
      const copy = (isTollFreeNumber(row.phone_number) ? tollFreeCopy(approval, texting) : null) ?? activeCopy(approval, texting);
      return {
        status: row.status,
        tone: "live",
        headline: copy.headline,
        detail: copy.detail,
        phoneNumber: row.phone_number,
        recovery:
          approval === "rejected" || approval === "needs_changes" || approval === "suspended" || approval === "paused" || approval === "not_filed"
            ? "support"
            : "none",
        errorCode: approval === "rejected" || approval === "needs_changes" ? reason : null,
        lastTestOkAt: row.last_test_ok_at,
      };
    }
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
        detail: detailForError(recoveryFromError, texting),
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
              `This number was given up and is never reused. ${untilApproved(texting)}`,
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
              `This studio's previous sender setup was closed. ${untilApproved(texting)}`,
            phoneNumber: null,
            recovery: "none",
            errorCode: null,
            lastTestOkAt: null,
          };
  }
}

const MEANWHILE: Record<SenderTexting, string> = {
  shared: "Meanwhile, its texts to clients leave from Hone's shared number, and email reminders still go out as usual.",
  none: "Meanwhile, this studio sends no texts, and email reminders still go out as usual.",
  paused: "Meanwhile, Hone has paused this studio's texts, so it sends none. Email reminders still go out as usual.",
};

function detailForError(route: RecoveryRoute, texting: SenderTexting): string {
  const meanwhile = MEANWHILE[texting];
  switch (route) {
    case "retry":
      return `Setup stopped part-way. Contact Hone support to try again. ${meanwhile}`;
    case "operator_decision":
      return `The number or messaging service did not match what Hone expected. Hone will review it. ${meanwhile}`;
    case "release_only":
      return `This number cannot be set up. Contact Hone support to choose another. ${meanwhile}`;
    case "support":
    case "none":
      return `Setup stopped. Contact Hone support to finish it. ${meanwhile}`;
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
