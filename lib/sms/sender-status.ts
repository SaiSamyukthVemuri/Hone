import type { SupabaseClient } from "@supabase/supabase-js";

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

export type SenderTexting = "shared" | "none" | "paused";

// Constraint: on main every text leaves through the environment sender (lib/sms/twilio.ts), so "shared" means exactly
// what sendSmsSafely needs before it can send.
export function sharedSenderTexting(env: Record<string, string | undefined> = process.env): SenderTexting {
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) return "none";
  return env.TWILIO_MESSAGING_SERVICE_SID || env.TWILIO_FROM_NUMBER ? "shared" : "none";
}

const SHARED_SENDS = "Messages are sent using Hone's shared sender.";
const NONE_SENDS = "This studio sends no texts for now. Email reminders still go out as usual.";
const PAUSED_SENDS = "Hone has paused this studio's texts, so it sends none. Email reminders still go out as usual.";
const sendsNow = (texting: SenderTexting) =>
  texting === "shared" ? SHARED_SENDS : texting === "paused" ? PAUSED_SENDS : NONE_SENDS;

export function presentSenderStatus(read: SenderRead, texting: SenderTexting = "none"): SenderStatusView {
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
        `This studio has no SMS sender of its own. ${sendsNow(texting)}`,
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
          `This studio has no SMS sender of its own. ${sendsNow(texting)}`,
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
        headline: "Sender active",
        detail: "This studio has its own number and it has passed a send test.",
        phoneNumber: row.phone_number,
        recovery: "none",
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
              `This number was given up and is never reused. ${sendsNow(texting)}`,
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
              `This studio's previous sender setup was closed. ${sendsNow(texting)}`,
            phoneNumber: null,
            recovery: "none",
            errorCode: null,
            lastTestOkAt: null,
          };
  }
}

const MEANWHILE: Record<SenderTexting, string> = {
  shared: "Meanwhile, any texts go from Hone's shared number, and email reminders still go out as usual.",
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
