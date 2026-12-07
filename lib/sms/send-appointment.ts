import { safeLog } from "@/lib/logging/safe-log";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Client, Studio, SmsType } from "@/lib/types/database";
import {
  clientManagePageAllowed,
  clientSelfServicePolicyFromStudio,
  type ClientSelfServicePolicyColumns,
  type ClientSelfServiceStudioFlags,
} from "@/lib/booking/client-self-service-policy";
import {
  buildBookingConfirmationSms,
  build24hReminderSms,
  build2hReminderSms,
} from "./templates";
import {
  outboundSmsFence,
  sendSmsSafely,
  type SendSmsResult,
} from "./twilio";
import {
  beginAppointmentSmsMessage,
  settleOutcomeForSend,
  settleSmsMessage,
  smsStatusCallbackUrl,
  type AppointmentSmsPurpose,
} from "./delivery-ledger";
import {
  passesConsentGate,
  type ConsentGateInput,
} from "./consent-gate";
import { checkAppointmentSmsPermission, noteProviderOptOut } from "./consent-ledger-store";
import { resolveStudioSmsSender, skipReasonForSenderRefusal, type StudioSenderResolution } from "./studio-sender";

/** An APPROVED studio sender (HON-93): the Messaging Service to send through and the number STOP and START are scoped to. */
type ApprovedSender = Extract<StudioSenderResolution, { ok: true }>;
import { lookupPhoneWideSuppression, type PhoneSuppressionAnswer } from "./phone-suppression-lookup";

/** The phone-wide STOP read. Defaults to the database lookup; tests inject one. */
type PhoneSuppressionRead = (phone: string) => Promise<PhoneSuppressionAnswer>;

// STOP IS PHONE-WIDE FOR APPOINTMENT TEXTS TOO (0208, same law as the waitlist sends). An inbound STOP stamps every
// client row that has the number when it arrives; a row created later (a booking at another studio, an owner adding the
// client) carries no stamp, and fresh consent on it must not reopen the number. So after the row's own gate, the send
// asks whether the NUMBER is on the STOP list anywhere in Hone, at ANY sender (a STOP to one number blocks every number).
// A read that fails or cannot be shown complete does not send. Nothing here restores consent: only an explicit START to the
// number this text goes from lifts it, for that number only (Sam, 7 Dec 2026; lib/sms/phone-suppression-lookup.ts, appointment scope).
// Checked AFTER the 0409/0410 permission check (so its specific reasons survive) and BEFORE the claim, so a refusal spends
// no attempt and raises no alert.
async function phoneWideStopSkip(
  admin: SupabaseClient,
  normalizedPhone: string,
  sender: string,
  read: PhoneSuppressionRead | undefined,
): Promise<"phone_opted_out" | "suppression_check_failed" | null> {
  const answer = await (read ?? ((p: string) => lookupPhoneWideSuppression(admin, p, { scope: "appointment", sender })))(normalizedPhone);
  if (!answer.ok) return "suppression_check_failed";
  return answer.suppressed ? "phone_opted_out" : null;
}

// SMS send helpers used by the booking, reschedule, and reminder cron
// paths. Each top-level function follows the strict claim-then-send-
// then-record pattern documented in the migration 0049 header:
//
//   1. claimSmsSend (DB RPC) atomically reserves the right to send
//      one SMS of this type for this appointment. Increments the
//      send_attempts counter, stamps claimed_at. If another process
//      holds a fresh claim, or attempts are exhausted, or the SMS has
//      already been sent, returns false and we bail.
//   2. Only after a successful claim do we POST to Twilio.
//   3. In a `finally`, recordSmsResult (DB RPC) stamps sent_at on
//      success and clears claimed_at; on failure it just clears
//      claimed_at. Attempts are NOT incremented here; the claim
//      already did.
//
// A crashed process between claim and record leaves a stale claim;
// after 5 minutes the next claim_sms_send call can reclaim. That is
// the intended fallback for hard crashes; ordinary failures are
// covered by the finally block.
//
// SMS-00/SMS-02: every provider attempt also gets a row in the delivery
// ledger (lib/sms/delivery-ledger.ts), named in its StatusCallback so
// Twilio's delivery reports land on it. The ledger records; it never
// decides. claim_sms_send stays the authority on whether a send happens,
// and record_sms_result is written BEFORE the ledger row is settled: the
// settle is best-effort and must never stand between the provider's answer
// and the authoritative record.
//
// Every send path also checks the studio toggle, the client's
// sms_consent_at / sms_opted_out_at, that we have a normalizable
// phone, and that the appointment has not already been sent (the
// last is also enforced by claim_sms_send; we short-circuit early to
// avoid an unnecessary DB roundtrip on common skip cases).

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

export type SmsSendResult =
  | { ok: true; messageSid: string }
  | { ok: false; skipped: true; reason: string }
  | { ok: false; skipped?: false; error: string; retryable: boolean };

/**
 * SMS-02: what a reminder send tells the cron. It says two things SmsSendResult
 * cannot (Codex P2 4232680581):
 * - POSSIBLY SENT. The provider was asked and its answer was lost (a 5xx, a
 *   timeout, a reset mid-request, a success without a readable SID), so it may
 *   have the message. It is recorded as sent and never retried, and the cron
 *   still counts it as a failed attempt -- but it is no longer
 *   indistinguishable from a definite refusal.
 * - WHAT THE MESSAGE CARRIED. Whether the message the provider has, or may
 *   have, carries the intake link, read from the message itself, so the cron
 *   accounts for that link exactly when it may be in the client's hands.
 */
export type ReminderSmsResult =
  | { ok: true; messageSid: string; intakeLinkIncluded: boolean }
  | { ok: false; skipped: true; reason: string }
  | {
      ok: false;
      skipped?: false;
      possiblySent: true;
      error: string;
      retryable: false;
      intakeLinkIncluded: boolean;
    }
  | { ok: false; skipped?: false; possiblySent?: false; error: string; retryable: boolean };

// Re-export for callers that import alongside the send helpers.
export type { SmsType };

// Closed diagnostic fields only: provider text, recipient details and provider
// identifiers never enter the third-party console. RPC/result authority is unchanged.
function smsTypeForLog(value: unknown): string {
  return value === "confirmation" || value === "reminder_24h" || value === "reminder_2h" ? value : "unknown";
}
function smsAttemptForLog(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 3 ? value : null;
}
const SMS_LOG_FAILURES = new Set([
  "twilio_timeout", "twilio_network", "twilio_unreachable", "twilio_unreadable_success",
  "twilio_not_configured", "twilio_missing_sender", "twilio_invalid_sender",
  "sms_fenced_non_production", "sms_render_failed", "reminder_claim_unavailable",
  "sms_send_unknown", "sms_send_exception",
]);
function smsFailureForLog(value: unknown): string {
  if (typeof value !== "string") return "provider_or_transport";
  if (value.startsWith("exception:")) return "sms_send_exception";
  const ambiguous = value.endsWith(":outcome_unknown");
  const tag = ambiguous ? value.slice(0, -":outcome_unknown".length) : value;
  return SMS_LOG_FAILURES.has(tag) || /^twilio_http_[1-5][0-9]{2}$/.test(tag)
    ? `${tag}${ambiguous ? ":outcome_unknown" : ""}` : "provider_or_transport";
}

// Best-effort diagnostics must not replace RPC outcomes or suppress alerts.
function logSmsDiagnostic(payload: string): void {
  try { safeLog.error(payload); } catch { /* Best-effort logging only. */ }
}

// ---------------------------------------------------------------------------
// Low-level claim/record wrappers
// ---------------------------------------------------------------------------

export async function claimSmsSend(
  admin: SupabaseClient,
  appointmentId: string,
  smsType: SmsType,
): Promise<boolean> {
  const { data, error } = await admin.rpc("claim_sms_send", {
    p_appointment_id: appointmentId,
    p_sms_type: smsType,
  });
  if (error) {
    logSmsDiagnostic(
      JSON.stringify({
        event: "claim_sms_send_failed",
        smsType: smsTypeForLog(smsType),
        timestamp: new Date().toISOString(),
      }),
    );
    return false;
  }
  return data === true;
}

export async function recordSmsResult(
  admin: SupabaseClient,
  appointmentId: string,
  smsType: SmsType,
  success: boolean,
): Promise<void> {
  const { error } = await admin.rpc("record_sms_result", {
    p_appointment_id: appointmentId,
    p_sms_type: smsType,
    p_success: success,
  });
  if (error) {
    // We intentionally do not throw. record_sms_result running after a
    // successful Twilio POST is the only way to stamp sent_at, so a
    // failure here means the row may still appear "not sent" in the DB
    // and the next cron pass could attempt a duplicate. The 5-minute
    // claim window provides a partial backstop; this log is the
    // operator's signal that something is wrong with Postgres.
    logSmsDiagnostic(
      JSON.stringify({
        event: "record_sms_result_failed",
        smsType: smsTypeForLog(smsType),
        success: success === true,
        timestamp: new Date().toISOString(),
      }),
    );
  }
}

// PR #153. SMS give-up threshold. SMS retries are bounded by the
// claim_sms_send RPC's claim window (see migration 0049 + 0062);
// most non-retryable failures are Twilio rejections that should not
// be re-attempted (e.g. opt-out code 21610). We surface a
// warning-severity ops alert when retryable=false OR the attempt
// hit a cap. Lower-numbered retryable attempts stay log-only.
const SMS_GIVE_UP_ATTEMPT_THRESHOLD = 3;

/** Observation only: never reserves, releases, authorizes or retries a send. */
async function readUnsentReminderAttemptNumber(
  admin: SupabaseClient,
  studioId: string,
  appointmentId: string,
  smsType: "reminder_24h" | "reminder_2h",
): Promise<number | undefined> {
  const attemptsColumn = `sms_${smsType}_send_attempts`;
  const sentColumn = `sms_${smsType}_sent_at`;
  const claimedColumn = `sms_${smsType}_claimed_at`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("reminder accounting unavailable")), 1_000);
    });
    // Run after authoritative result recording and ledger settlement. A
    // current sent marker or active claim cannot be called exhausted. Abort
    // is best effort; the race also bounds a read that ignores cancellation.
    const { data, error } = await Promise.race([
      admin.from("appointments")
        .select(`${attemptsColumn}, ${sentColumn}, ${claimedColumn}`)
        .eq("id", appointmentId)
        .eq("studio_id", studioId)
        .abortSignal(AbortSignal.timeout(1_000))
        .maybeSingle(),
      timeout,
    ]);
    if (error) throw new Error("reminder accounting unavailable");
    const row: unknown = data;
    if (!row || typeof row !== "object" || Array.isArray(row)) return undefined;
    const accounting = row as Record<string, unknown>;
    const attempts = accounting[attemptsColumn];
    return accounting[sentColumn] === null && accounting[claimedColumn] === null &&
      typeof attempts === "number" && Number.isSafeInteger(attempts) && attempts >= 0
      ? attempts : undefined;
  } catch {
    try {
      safeLog.error(JSON.stringify({
        event: "sms_reminder_attempt_read_failed", smsType,
        timestamp: new Date().toISOString(),
      }));
    } catch { /* Preserve the send result even when its observer diagnostic fails. */ }
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}


export function logSmsFailure(opts: {
  appointmentId: string;
  smsType: SmsType;
  error: string;
  retryable: boolean;
  attemptNumber?: number;
  // PR #153. Optional studio id surfaces on the ops alert.
  studioId?: string | null;
}): void {
  logSmsDiagnostic(
    JSON.stringify({
      event: "sms_send_failed",
      smsType: smsTypeForLog(opts.smsType),
      error: smsFailureForLog(opts.error),
      retryable: opts.retryable === true,
      attemptNumber: smsAttemptForLog(opts.attemptNumber),
      timestamp: new Date().toISOString(),
    }),
  );
  const isFinalAttempt =
    !opts.retryable ||
    (typeof opts.attemptNumber === "number" &&
      opts.attemptNumber >= SMS_GIVE_UP_ATTEMPT_THRESHOLD);
  if (!isFinalAttempt) return;
  // Fire-and-forget; recordOpsAlert never throws to the caller.
  void (async () => {
    try {
      const { recordOpsAlert } = await import("@/lib/ops/alerts");
      await recordOpsAlert({
        severity: "warning",
        event: "sms_send_failed",
        message: `SMS ${smsTypeForLog(opts.smsType)} gave up after ${smsAttemptForLog(opts.attemptNumber) ?? "?"} attempts.`,
        studioId: opts.studioId ?? null,
        appointmentId: opts.appointmentId,
        route: "lib/sms/send-appointment",
        safeDetails: {
          sms_type: smsTypeForLog(opts.smsType),
          attempt_number: smsAttemptForLog(opts.attemptNumber),
          retryable: opts.retryable === true,
          provider_error: smsFailureForLog(opts.error),
        },
      });
    } catch {
      // Swallow alerting exceptions so the SMS path is never broken.
    }
  })();
}

// ---------------------------------------------------------------------------
// Public send helpers
// ---------------------------------------------------------------------------

type SendConfirmationInput = {
  admin: SupabaseClient;
  appointmentId: string;
  startsAt: Date;
  timezone: string;
  studio: Pick<
    Studio,
    // PR #155: "id" included so SMS alerts carry studio_id (see
    // ConsentGateInput comment above).
    | "id"
    | "name"
    | "send_confirmation_sms"
    | "send_24h_sms_reminders"
    | "send_2h_sms_reminders"
  > &
    // HON-47. Required on Studio since 0234, but absent on a hand-built input and
    // then meaning today's behaviour: only clientSelfServicePolicyFromStudio reads them.
    ClientSelfServiceStudioFlags;
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & Pick<ConsentGateInput["client"], "sms_opt_out_source">;
  intakeUrl: string | null;
  // Single neutral manage-appointment link the SMS carries. Resolves
  // to /manage/<token>, which surfaces both reschedule and cancel as
  // follow-on actions after showing the studio's policies. Null when
  // the appointment has no cancellation_token (very old rows that
  // pre-date the PR 0025 token backfill); in that case the SMS omits
  // the manage line entirely.
  manageUrl: string | null;
  /** Test seam: the phone-wide STOP read. Defaults to the database lookup. */
  phoneSuppression?: PhoneSuppressionRead;
};

// HON-47. The SMS carries one link, /manage, which exists to reach cancel,
// reschedule or the portal. When the studio offers none of them online the line
// is dropped and the message still sends. Decided here, in the sender, so every
// caller inherits it. Exported for its unit test.
export function smsManageUrlFor(
  studio: ClientSelfServicePolicyColumns,
  manageUrl: string | null,
): string | null {
  return clientManagePageAllowed(clientSelfServicePolicyFromStudio(studio))
    ? manageUrl
    : null;
}

export async function sendBookingConfirmationSmsToClient(
  input: SendConfirmationInput,
): Promise<SmsSendResult> {
  return sendOne({
    admin: input.admin,
    appointmentId: input.appointmentId,
    smsType: "confirmation",
    studio: input.studio,
    client: input.client,
    // Body builder does not depend on the phone; the callback API is
    // shared with the reminder helpers below to keep sendOne uniform.
    buildBody: (_phone, smsStudioName) =>
      buildBookingConfirmationSms({
        studioName: smsStudioName,
        startsAt: input.startsAt,
        timezone: input.timezone,
        intakeUrl: input.intakeUrl,
        manageUrl: smsManageUrlFor(input.studio, input.manageUrl),
      }),
    to: (normalizedPhone) => normalizedPhone,
    phoneSuppression: input.phoneSuppression,
  });
}

/** A cron reminder window, as reminderWindowIso returns it. */
export type ReminderWindow = { startIso: string; endIso: string };

export type SendReminderInput = {
  admin: SupabaseClient;
  appointmentId: string;
  /**
   * The cron window this reminder belongs to (reminderWindowIso). The start is
   * RE-READ after the claim and must still fall inside it.
   */
  window: ReminderWindow;
  timezone: string;
  // A FRESH secure intake link, or null. The cron passes non-null ONLY when
  // send_intake_reminders is on, this window's SMS toggle is on, and the LIVE
  // intake read said in_progress. The consent gate, the claim and the Twilio
  // contract below are untouched by it.
  intakeUrl?: string | null;
  studio: Pick<
    Studio,
    // PR #155: "id" included so SMS alerts carry studio_id (see
    // ConsentGateInput comment above).
    | "id"
    | "name"
    | "send_confirmation_sms"
    | "send_24h_sms_reminders"
    | "send_2h_sms_reminders"
  > &
    // HON-47. Required on Studio since 0234, but absent on a hand-built input and
    // then meaning today's behaviour: only clientSelfServicePolicyFromStudio reads them.
    ClientSelfServiceStudioFlags;
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & Pick<ConsentGateInput["client"], "sms_opt_out_source">;
  /**
   * The neutral /manage/<token> link for a start, or null. A BUILDER rather
   * than a URL: the token expires at the appointment's start, so it is minted
   * from the start read after the claim -- never from the one the window
   * query saw, which a move may already have replaced.
   */
  manageUrlFor: (startsAt: Date) => string | null;
  /**
   * The cron run's ledger budget (createLedgerBudget), or absent. Both SMS
   * passes of one run share it, so their ledger waits together stay within
   * LEDGER_RUN_BUDGET_MS. Absent, each ledger step is bounded on its own, as
   * the booking confirmation's are.
   */
  ledgerBudget?: LedgerBudget;
  /** Test seam: the phone-wide STOP read. Defaults to the database lookup. */
  phoneSuppression?: PhoneSuppressionRead;
};

export async function send24hReminderSmsToClient(
  input: SendReminderInput,
): Promise<ReminderSmsResult> {
  return sendReminder("reminder_24h", input);
}

export async function send2hReminderSmsToClient(
  input: SendReminderInput,
): Promise<ReminderSmsResult> {
  return sendReminder("reminder_2h", input);
}

type ReminderClaim =
  | { result: "claimed"; startsAt: Date }
  | { result: "not_claimed" | "not_confirmed" | "outside_window" | "not_found" | "invalid_input" }
  /** The command could not be reached or answered unreadably. It is one
   *  transaction, so nothing was claimed and no attempt was spent. */
  | { result: "unavailable" };

const REMINDER_CLAIM_REFUSALS = new Set([
  "not_claimed",
  "not_confirmed",
  "outside_window",
  "not_found",
  "invalid_input",
]);

/**
 * claim_reminder_sms_send (0206): under the appointment row lock, refuse
 * unless the appointment is confirmed and starts inside this cron window, then
 * claim with claim_sms_send -- one transaction. The start it returns is the one
 * the reminder names.
 */
async function claimReminderSmsSend(
  admin: SupabaseClient,
  appointmentId: string,
  smsType: "reminder_24h" | "reminder_2h",
  window: ReminderWindow,
): Promise<ReminderClaim> {
  try {
    const { data, error } = await admin.rpc("claim_reminder_sms_send", {
      p_appointment_id: appointmentId,
      p_sms_type: smsType,
      p_window_start: window.startIso,
      p_window_end: window.endIso,
    });
    if (error) return { result: "unavailable" };
    const row = (Array.isArray(data) ? data[0] : data) as
      | { result?: unknown; starts_at?: unknown }
      | null;
    if (row?.result === "claimed") {
      const startsAt = new Date(String(row.starts_at));
      return Number.isNaN(startsAt.getTime())
        ? { result: "unavailable" }
        : { result: "claimed", startsAt };
    }
    if (typeof row?.result === "string" && REMINDER_CLAIM_REFUSALS.has(row.result)) {
      return { result: row.result } as ReminderClaim;
    }
    return { result: "unavailable" };
  } catch {
    return { result: "unavailable" };
  }
}

/**
 * SMS-02 — one appointment reminder SMS: gated, claimed, re-validated, sent,
 * settled. Beyond sendOne's gate and claim it closes the two gaps the
 * reminder path had:
 *
 *  1. CANCELLED OR MOVED AFTER THE WINDOW QUERY. claim_sms_send validates
 *     nothing, and the old re-check ran before it. The claim now goes through
 *     claim_reminder_sms_send, which checks status and window under the
 *     appointment row lock and claims in the same transaction: a cancelled
 *     appointment, or one moved out of this window, is refused without
 *     spending an attempt, and the message and its manage link are built from
 *     the start the claim returns -- so a move made before the send is
 *     reminded at its new start.
 *
 *  2. AN ANSWER THAT WAS LOST. Twilio takes no idempotency key, so an
 *     ambiguous attempt may already have reached the client, and retrying it
 *     could send the reminder twice. It is recorded as sent -- no automatic
 *     retry -- and the ledger keeps it `unknown` until a delivery callback
 *     says what happened; a failure then raises an ops alert. It is returned
 *     as POSSIBLY SENT (ReminderSmsResult), never as a definite failure, so
 *     the cron can account for the intake link it may have carried. A
 *     definite refusal (including a connection that never opened) is retried
 *     on a later fire, within the 3-attempt budget, as before.
 *
 *  3. THE RECORD BEFORE THE LEDGER. record_sms_result is written as soon as
 *     the provider answers; only then is the ledger row settled. A settle
 *     that hangs, or an invocation killed during it, can no longer leave an
 *     accepted (or possibly accepted) reminder holding only its claim, which
 *     goes stale after five minutes and is reclaimed -- a duplicate. What is
 *     left is the one round trip between the answer and that record. Each
 *     ledger step is also bounded (LEDGER_STEP_BOUND_MS), so neither the row
 *     before the send nor the settle after it can outlast the claim lease;
 *     and the cron's run shares ONE ledger budget across both of its SMS
 *     passes (LEDGER_RUN_BUDGET_MS), so the ledger cannot stall the batch
 *     however many reminders it carries.
 *
 * A claim that could not be reached is a SKIP: no provider request was made
 * and no attempt spent, so the cron never counts it as an attempt.
 *
 * NOT HERE: a fresh reminder after a move whose reminder already went out.
 * The slot is recorded exactly as the provider answered; re-arming it safely
 * needs start-bound claims for email and SMS alike (follow-up SMS-03,
 * docs/13_BACKLOG_AND_DECISIONS.md).
 */
async function sendReminder(
  smsType: "reminder_24h" | "reminder_2h",
  args: SendReminderInput,
): Promise<ReminderSmsResult> {
  const gate = passesConsentGate({
    studio: args.studio,
    client: args.client,
    smsType,
  });
  if (!gate.ok) {
    return { ok: false, skipped: true, reason: gate.reason };
  }

  const fence = outboundSmsFence();
  if (!fence.allowed) {
    return { ok: false, skipped: true, reason: fence.reason };
  }

  // HON-93 / 0423: the studio's own APPROVED sender (active and A2P-verified), or no SMS at all. There is no fallback to Hone's number. A
  // skip here is recorded as the reason and touches no claim; the email pass is separate and unaffected.
  const sender = await resolveStudioSmsSender(args.admin, args.studio.id);
  if (!sender.ok) {
    return { ok: false, skipped: true, reason: skipReasonForSenderRefusal(sender.reason) };
  }

  // 0409 / 0410: consent for THIS purpose at this studio and phone, and no standing STOP, read at send time. A scheduled reminder for a
  // phone that said STOP after it was queued stops here. A read failure is a skip (no SMS); the email pass is separate and unaffected.
  // The STOP is read for THIS studio's number: a STOP to any number blocks it until a START to this number (Sam, 7 Dec 2026).
  const permission = await checkAppointmentSmsPermission(args.admin, {
    studioId: args.studio.id,
    phone: gate.normalizedPhone,
    sender: sender.senderE164,
    rowStopAt: args.client.sms_opt_out_source === "twilio_stop" ? args.client.sms_opted_out_at : null,
    rowConsentAt: args.client.sms_consent_at ?? null,
    smsType,
    appointmentId: args.appointmentId,
  });
  if (!permission.ok) {
    return { ok: false, skipped: true, reason: permission.reason };
  }

  const stopSkip = await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender.senderE164, args.phoneSuppression);
  if (stopSkip) {
    return { ok: false, skipped: true, reason: stopSkip };
  }

  // (1) Validate and claim in ONE transaction. A refusal spends no attempt;
  // an unreachable command spends none either (it rolled back), and is
  // retried on a later fire.
  const claim = await claimReminderSmsSend(args.admin, args.appointmentId, smsType, args.window);
  if (claim.result === "unavailable") {
    logSmsFailure({
      appointmentId: args.appointmentId,
      smsType,
      error: "reminder_claim_unavailable",
      retryable: true,
      studioId: args.studio.id,
    });
    // Logged, but a skip: nothing reached the provider.
    return { ok: false, skipped: true, reason: "reminder_claim_unavailable" };
  }
  if (claim.result !== "claimed") {
    return { ok: false, skipped: true, reason: claim.result };
  }
  const startsAt = claim.startsAt;

  let attempt: LedgeredAttempt;
  let intakeLinkIncluded = false;
  try {
    const build = smsType === "reminder_24h" ? build24hReminderSms : build2hReminderSms;
    const body = build({
      studioName: await resolveStudioSmsName(args.admin, args.studio),
      startsAt,
      timezone: args.timezone,
      manageUrl: smsManageUrlFor(args.studio, args.manageUrlFor(startsAt)),
      intakeUrl: args.intakeUrl ?? null,
    });
    // What this message carries, read from the message itself.
    intakeLinkIncluded = Boolean(args.intakeUrl) && body.includes(args.intakeUrl as string);
    attempt = await sendWithLedgerRow({
      admin: args.admin,
      studioId: args.studio.id,
      appointmentId: args.appointmentId,
      smsType,
      to: gate.normalizedPhone,
      body,
      sender,
      budget: args.ledgerBudget,
    });
  } catch {
    // sendSmsSafely and the ledger never throw, so an exception here came from
    // building the message: nothing reached the provider.
    attempt = {
      result: { ok: false, error: "sms_render_failed", retryable: false, attempt: "none" },
      messageId: null,
    };
  }
  const result = attempt.result;

  // (2) The AUTHORITATIVE record, first. Sent, or possibly sent, counts as
  // sent: an ambiguous attempt is never retried automatically.
  const providerMayHaveIt = result.ok || result.attempt === "ambiguous";
  await recordSmsResult(args.admin, args.appointmentId, smsType, providerMayHaveIt);

  // (3) Then the best-effort ledger settle, within the run's ledger budget.
  await settleLedgerRow(args.admin, attempt, args.ledgerBudget);

  if (result.ok) {
    // MSG-007: minimum necessary. No appointment id (#828 G-26) and no
    // destination, masked or not: the delivery ledger row carries both.
    safeLog.info(
      JSON.stringify({
        event: "sms_sent",
        smsType,
        messageSid: result.messageSid,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: true, messageSid: result.messageSid, intakeLinkIncluded };
  }

  const ambiguous = result.attempt === "ambiguous";
  const attemptNumber = !ambiguous && result.retryable
    ? await readUnsentReminderAttemptNumber(args.admin, args.studio.id, args.appointmentId, smsType)
    : undefined;
  logSmsFailure({
    appointmentId: args.appointmentId,
    smsType,
    error: ambiguous ? `${result.error}:outcome_unknown` : result.error,
    // An ambiguous attempt is never retried automatically, so it is final.
    retryable: ambiguous ? false : result.retryable,
    attemptNumber,
    studioId: args.studio.id,
  });
  if (ambiguous) {
    // POSSIBLY SENT: recorded as sent above, never retried, and still a failed
    // attempt to the cron, which keeps the intake link's accounting.
    return { ok: false, possiblySent: true, error: result.error, retryable: false, intakeLinkIncluded };
  }
  return { ok: false, error: result.error, retryable: result.retryable };
}

// ---------------------------------------------------------------------------
// Ledger plumbing shared by every appointment SMS (SMS-00 / SMS-02)
// ---------------------------------------------------------------------------

const LEDGER_PURPOSE: Record<SmsType, AppointmentSmsPurpose> = {
  confirmation: "appointment_confirmation",
  reminder_24h: "appointment_reminder_24h",
  reminder_2h: "appointment_reminder_2h",
};

/** One provider attempt and the ledger row that names it (null without one). */
type LedgeredAttempt = { result: SendSmsResult; messageId: string | null };

/**
 * The ledger is bookkeeping, so it may never hold up an SMS. Each ledger step
 * is bounded far inside the five-minute claim lease, so a ledger row that
 * stalls cannot keep this worker paused until another run reclaims the stale
 * slot and sends it too. A step that runs out of time is abandoned, and the
 * send continues exactly as it does without a ledger. Its request may still
 * land later; a row left `claimed` is what monitoring surfaces as unresolved.
 */
export const LEDGER_STEP_BOUND_MS = 5_000;

/**
 * The reminder cron's allowance for the ledger: ONE budget per run, shared by
 * both SMS passes (Codex P1 4232680578). A bound per step alone is paid again
 * for every reminder in the sequential batch, so a stalled ledger would cost
 * the run seconds per reminder. With the budget:
 * - every ledger step waits at most what is left of it, and its wait is
 *   charged to it;
 * - a step that runs out of time spends the rest;
 * - once it is spent, no further ledger request is started in that run.
 * Every reminder is still claimed, sent and recorded, and the record still
 * comes before the settle; what is lost is only the ledger row, and with it
 * the delivery report, for the rest of that run. The next run starts afresh.
 */
export const LEDGER_RUN_BUDGET_MS = 5_000;

/** Milliseconds of ledger wait left to one cron run. Mutated as steps run. */
export type LedgerBudget = { remainingMs: number };

export function createLedgerBudget(): LedgerBudget {
  return { remainingMs: LEDGER_RUN_BUDGET_MS };
}

/**
 * Run one ledger step within LEDGER_STEP_BOUND_MS and, when given, within the
 * run's budget. `work` is a thunk so that a step the budget refuses is never
 * started: no request leaves.
 */
async function boundedLedgerStep<T>(
  step: "begin" | "settle",
  work: () => Promise<T>,
  onTimeout: T,
  budget?: LedgerBudget,
): Promise<T> {
  if (budget && budget.remainingMs <= 0) {
    console.error(
      JSON.stringify({
        event: "sms_ledger_step_skipped",
        step,
        reason: "run_budget_spent",
        timestamp: new Date().toISOString(),
      }),
    );
    return onTimeout;
  }
  const boundMs = budget ? Math.min(LEDGER_STEP_BOUND_MS, budget.remainingMs) : LEDGER_STEP_BOUND_MS;
  const startedAt = Date.now();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      console.error(
        JSON.stringify({
          event: "sms_ledger_step_timed_out",
          step,
          boundMs,
          timestamp: new Date().toISOString(),
        }),
      );
      resolve(onTimeout);
    }, boundMs);
  });
  try {
    // The ledger commands never reject (they log and answer null). An answer
    // that arrives after the bound is ignored.
    return await Promise.race([work(), expired]);
  } finally {
    clearTimeout(timer);
    if (budget) {
      budget.remainingMs = timedOut
        ? 0
        : Math.max(0, budget.remainingMs - (Date.now() - startedAt));
    }
  }
}

/**
 * One provider attempt with its ledger row: created after the claim and named
 * in the StatusCallback, so delivery reports land on it. FAIL-SOFT: without a
 * row the message is sent exactly as before, only without delivery reports.
 * Never throws.
 *
 * It does NOT settle the row. The caller records the authoritative slot
 * (record_sms_result) first and only then calls settleLedgerRow. A row that
 * does not come back within its bound, or that the run's spent budget never
 * requests, is abandoned and the message goes without a StatusCallback.
 */
async function sendWithLedgerRow(args: {
  admin: SupabaseClient;
  studioId: string;
  appointmentId: string;
  smsType: SmsType;
  to: string;
  body: string;
  sender: ApprovedSender;
  budget?: LedgerBudget;
}): Promise<LedgeredAttempt> {
  const messageId = await boundedLedgerStep(
    "begin",
    () =>
      beginAppointmentSmsMessage(args.admin, {
        studioId: args.studioId,
        appointmentId: args.appointmentId,
        purpose: LEDGER_PURPOSE[args.smsType],
      }),
    null,
    args.budget,
  );
  const result = await sendSmsSafely({
    to: args.to,
    body: args.body,
    messagingServiceSid: args.sender.messagingServiceSid,
    from: args.sender.senderE164,
    statusCallbackUrl: messageId ? smsStatusCallbackUrl(messageId) : null,
  });
  // 21610: the provider already blocks this pair; Hone records it as a STOP on this studio's number.
  await noteProviderOptOut(args.admin, args.to, result, args.sender.senderE164);
  return { result, messageId };
}

/**
 * Best-effort: settle the attempt's ledger row with the provider's answer.
 * Call only AFTER record_sms_result. Never throws, and never waits longer than
 * LEDGER_STEP_BOUND_MS, or than what is left of the run's budget; a row it
 * never settles stays `claimed`, which monitoring surfaces as unresolved.
 */
async function settleLedgerRow(
  admin: SupabaseClient,
  attempt: LedgeredAttempt,
  budget?: LedgerBudget,
): Promise<void> {
  if (attempt.messageId) {
    const messageId = attempt.messageId;
    await boundedLedgerStep(
      "settle",
      () => settleSmsMessage(admin, messageId, settleOutcomeForSend(attempt.result)),
      null,
      budget,
    );
  }
}

// ---------------------------------------------------------------------------
// Shared one-shot send (private)
// ---------------------------------------------------------------------------

type SendOneArgs = {
  admin: SupabaseClient;
  appointmentId: string;
  smsType: SmsType;
  studio: ConsentGateInput["studio"];
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & Pick<ConsentGateInput["client"], "sms_opt_out_source">;
  /** `smsStudioName` is the name the text carries (lib/sms/studio-display-name.ts resolveStudioSmsName). */
  buildBody: (normalizedPhone: string, smsStudioName: string) => string;
  to: (normalizedPhone: string) => string;
  phoneSuppression?: PhoneSuppressionRead;
};

/**
 * The confirmation send path (the reminders use sendReminder, which adds
 * the post-claim re-validation a scheduled send needs). Encapsulates:
 *   - consent gate and deployment fence
 *   - claim
 *   - Twilio POST with its ledger row (sendWithLedgerRow)
 *   - record_sms_result in finally
 *   - then the best-effort ledger settle (settleLedgerRow)
 *   - structured failure log
 *
 * Returns ok / skipped / error in a shape the caller can ignore
 * without breaking the booking or reschedule flow.
 */
async function sendOne(args: SendOneArgs): Promise<SmsSendResult> {
  const gate = passesConsentGate({
    studio: args.studio,
    client: args.client,
    smsType: args.smsType,
  });
  if (!gate.ok) {
    return { ok: false, skipped: true, reason: gate.reason };
  }

  // SMS-00: a deployment that may not send (a Vercel preview) skips BEFORE the
  // claim, so it neither spends an attempt nor reports a provider failure --
  // and an ops alert -- for a message it was never allowed to send.
  // sendSmsSafely refuses as well; this keeps that refusal silent here.
  const fence = outboundSmsFence();
  if (!fence.allowed) {
    return { ok: false, skipped: true, reason: fence.reason };
  }

  // HON-93 / 0423: the studio's own APPROVED sender, or no SMS (a recorded skip; no fallback to Hone's number), before any claim.
  const sender = await resolveStudioSmsSender(args.admin, args.studio.id);
  if (!sender.ok) {
    return { ok: false, skipped: true, reason: skipReasonForSenderRefusal(sender.reason) };
  }

  // 0409 / 0410: the same send-time permission as sendReminder (consent for the purpose, no standing STOP), before any claim.
  const permission = await checkAppointmentSmsPermission(args.admin, {
    studioId: args.studio.id,
    phone: gate.normalizedPhone,
    sender: sender.senderE164,
    rowStopAt: args.client.sms_opt_out_source === "twilio_stop" ? args.client.sms_opted_out_at : null,
    rowConsentAt: args.client.sms_consent_at ?? null,
    smsType: args.smsType,
    appointmentId: args.appointmentId,
  });
  if (!permission.ok) {
    return { ok: false, skipped: true, reason: permission.reason };
  }

  const stopSkip = await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender.senderE164, args.phoneSuppression);
  if (stopSkip) {
    return { ok: false, skipped: true, reason: stopSkip };
  }

  const claimed = await claimSmsSend(args.admin, args.appointmentId, args.smsType);
  if (!claimed) {
    return { ok: false, skipped: true, reason: "not_claimed" };
  }

  let success = false;
  let outcome: SmsSendResult = {
    ok: false,
    error: "sms_send_unknown",
    retryable: true,
  };
  let attempt: LedgeredAttempt | null = null;

  try {
    const body = args.buildBody(gate.normalizedPhone, await resolveStudioSmsName(args.admin, args.studio));
    const to = args.to(gate.normalizedPhone);
    attempt = await sendWithLedgerRow({
      admin: args.admin,
      studioId: args.studio.id,
      appointmentId: args.appointmentId,
      smsType: args.smsType,
      to,
      body,
      sender,
    });
    const result = attempt.result;
    success = result.ok;
    if (result.ok) {
      outcome = { ok: true, messageSid: result.messageSid };
    } else {
      outcome = {
        ok: false,
        error: result.error,
        retryable: result.retryable,
      };
      logSmsFailure({
        appointmentId: args.appointmentId,
        smsType: args.smsType,
        error: result.error,
        retryable: result.retryable,
        // PR #155: stamp studio_id on the resulting ops_alerts row so
        // the operator can filter alerts by studio. PR #153 already
        // accepted studioId as optional but the appointment SMS path
        // was not threading it through. studio.id is always available
        // because the SMS input types Pick "id" since PR #155.
        studioId: args.studio.id ?? null,
      });
    }
  } catch (err) {
    success = false;
    const message = err instanceof Error ? err.message : String(err);
    outcome = {
      ok: false,
      error: "sms_send_exception",
      retryable: true,
    };
    logSmsFailure({
      appointmentId: args.appointmentId,
      smsType: args.smsType,
      error: `exception:${message}`,
      retryable: true,
      // PR #155: stamp studio_id (see comment on the result-failure
      // branch above).
      studioId: args.studio.id ?? null,
    });
  } finally {
    await recordSmsResult(
      args.admin,
      args.appointmentId,
      args.smsType,
      success,
    );
  }
  // Only after the authoritative record: the best-effort ledger settle.
  if (attempt) await settleLedgerRow(args.admin, attempt);

  // Light, log-only side effect so the operator sees the outcome in
  // production logs. MSG-007: minimum necessary. No appointment id (#828
  // G-26) and no destination, masked or not ("+1***99" still discloses the
  // last two digits): the delivery ledger row carries both.
  if (success && outcome.ok) {
    safeLog.info(
      JSON.stringify({
        event: "sms_sent",
        smsType: args.smsType,
        messageSid: outcome.messageSid,
        timestamp: new Date().toISOString(),
      }),
    );
  }

  return outcome;
}
