import {
  beginReminderHandoff, claimAppointmentReminder, recordAppointmentReminder,
  reminderClaimIsCurrent, type HeldReminderClaim,
} from "@/lib/reminders/appointment-reminder-claim";
import { safeLog } from "@/lib/logging/safe-log";
import { nameInText } from "@/lib/sms/name-in-text";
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
  type AppointmentReplyPolicy,
} from "./templates";
import {
  outboundSmsFence,
  sendSmsSafely,
  type SendSmsResult,
} from "./twilio";
import {
  beginAppointmentSmsMessage,
  SMS_QUIET_HOURS_DEFERRED,
  settleOutcomeForSend,
  settleSmsMessage,
  smsStatusCallbackUrl,
  type AppointmentSmsPurpose,
  type SmsSkipReason,
} from "./delivery-ledger";
import {
  passesConsentGate,
  type ConsentGateInput,
} from "./consent-gate";
import { checkAppointmentSmsPermission, noteProviderOptOut, type AppointmentSmsPermission } from "./consent-ledger-store";
import { isSmsDestinationInScope } from "./phone";
import { resolveStudioSmsSender, skipReasonForSenderRefusal, smsDestinationScope, type StudioSenderResolution } from "./studio-sender";
import { resolveSenderWithinLimits } from "./texting-limits";
import { sameAccount } from "./twilio-account";

type ApprovedSender = Extract<StudioSenderResolution, { ok: true }>;

function appointmentReplyPolicy(sender: ApprovedSender): AppointmentReplyPolicy {
  return sender.account.owner === "hone" ? "managed" : "legacy";
}
import { lookupPhoneWideSuppression, type PhoneSuppressionAnswer } from "./phone-suppression-lookup";
import { readStudioSmsPauseState } from "./studio-pause";
import { isSmsDestinationBlocked, noteSmsSendDestination } from "./destination-block";

type PhoneSuppressionRead = (phone: string) => Promise<PhoneSuppressionAnswer>;

async function phoneWideStopSkip(
  admin: SupabaseClient,
  normalizedPhone: string,
  sender: ApprovedSender,
  read: PhoneSuppressionRead | undefined,
): Promise<"phone_opted_out" | "suppression_check_failed" | null> {
  const answer = await (read ?? ((p: string) => lookupPhoneWideSuppression(admin, p, { scope: "appointment", sender: sender.senderE164, account: sender.account })))(normalizedPhone);
  if (!answer.ok) return "suppression_check_failed";
  return answer.suppressed ? "phone_opted_out" : null;
}



// Constraint: the alarm never changes the refusal; the consent gate already passed, so texting is on.
async function alarmIfAllowlistRefused(studioId: string, refusal: Extract<StudioSenderResolution, { ok: false }>): Promise<void> {
  if (refusal.reason !== "no_active_sender" || refusal.sendingClosed) return;
  try {
    const { alarmActiveStudioNotAllowlisted } = await import("./allowlist-alarm");
    await alarmActiveStudioNotAllowlisted({ studioId, textingEnabled: true });
  } catch {}
}

export type SmsSendResult =
  | { ok: true; messageSid: string }
  | { ok: false; skipped: true; reason: string }
  | { ok: false; skipped?: false; error: string; retryable: boolean };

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

export type { SmsType };

function smsTypeForLog(value: unknown): string {
  return value === "confirmation" || value === "reminder_24h" || value === "reminder_2h" ? value : "unknown";
}
function smsAttemptForLog(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 3 ? value : null;
}
const SMS_LOG_FAILURES = new Set([
  "twilio_timeout", "twilio_network", "twilio_unreachable", "twilio_unreadable_success",
  "twilio_not_configured", "twilio_key_not_read", "twilio_missing_sender", "twilio_invalid_sender",
  "sms_fenced_non_production", "sms_destination_unsupported", "sms_destination_outside_sender_scope", "sms_render_failed", "reminder_claim_unavailable",
  "sms_send_unknown", "sms_send_exception",
  "permission_read_failed", "sender_read_failed",
]);
function smsFailureForLog(value: unknown): string {
  if (typeof value !== "string") return "provider_or_transport";
  if (value.startsWith("exception:")) return "sms_send_exception";
  const ambiguous = value.endsWith(":outcome_unknown");
  const tag = ambiguous ? value.slice(0, -":outcome_unknown".length) : value;
  return SMS_LOG_FAILURES.has(tag) || /^twilio_http_[1-5][0-9]{2}$/.test(tag)
    ? `${tag}${ambiguous ? ":outcome_unknown" : ""}` : "provider_or_transport";
}

function logSmsDiagnostic(payload: string): void {
  try { safeLog.error(payload); } catch {}
}


export async function claimSmsSend(
  admin: SupabaseClient,
  appointmentId: string,
  smsType: SmsType,
): Promise<"claimed" | "not_claimed" | "unavailable"> {
  let answer: unknown;
  try {
    const { data, error } = await admin.rpc("claim_sms_send", {
      p_appointment_id: appointmentId,
      p_sms_type: smsType,
    });
    answer = error ? undefined : data;
  } catch { }
  if (typeof answer !== "boolean") {
    logSmsDiagnostic(
      JSON.stringify({
        event: "claim_sms_send_failed",
        smsType: smsTypeForLog(smsType),
        timestamp: new Date().toISOString(),
      }),
    );
    return "unavailable";
  }
  return answer ? "claimed" : "not_claimed";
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

const SMS_GIVE_UP_ATTEMPT_THRESHOLD = 3;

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
    } catch {}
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
    }
  })();
}


type SendConfirmationInput = {
  admin: SupabaseClient;
  appointmentId: string;
  startsAt: Date;
  timezone: string;
  studio: Pick<
    Studio,
    | "id"
    | "name"
    | "send_confirmation_sms"
    | "send_24h_sms_reminders"
    | "send_2h_sms_reminders"
  > &
    ClientSelfServiceStudioFlags;
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & Pick<ConsentGateInput["client"], "sms_opt_out_source">;
  intakeUrl: string | null;
  manageUrl: string | null;
  phoneSuppression?: PhoneSuppressionRead;
};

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
    buildBody: (_phone, smsStudioName, replyPolicy) =>
      buildBookingConfirmationSms({
        studioName: smsStudioName,
        replyPolicy,
        startsAt: input.startsAt,
        timezone: input.timezone,
        intakeUrl: input.intakeUrl,
        manageUrl: smsManageUrlFor(input.studio, input.manageUrl),
      }),
    to: (normalizedPhone) => normalizedPhone,
    phoneSuppression: input.phoneSuppression,
  });
}

export type ReminderWindow = { startIso: string; endIso: string };

export type SendReminderInput = {
  admin: SupabaseClient;
  appointmentId: string;
  clientId: string;
  window: ReminderWindow;
  timezone: string;
  intakeUrl?: string | null;
  studio: Pick<
    Studio,
    | "id"
    | "name"
    | "send_confirmation_sms"
    | "send_24h_sms_reminders"
    | "send_2h_sms_reminders"
  > &
    ClientSelfServiceStudioFlags;
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & Pick<ConsentGateInput["client"], "sms_opt_out_source">;
  manageUrlFor: (startsAt: Date) => string | null;
  ledgerBudget?: LedgerBudget;
  phoneSuppression?: PhoneSuppressionRead;
  dispatchAllowed?: (nowMs: number, startsAt: Date) => boolean;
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
  | { result: "claimed"; claim: HeldReminderClaim }
  | { result: "not_claimed" | "not_confirmed" | "outside_window" | "not_found" | "invalid_input" | "already_delivered" }
  | { result: "unavailable" };

async function claimReminderSmsSend(
  admin: SupabaseClient,
  appointmentId: string,
  smsType: "reminder_24h" | "reminder_2h",
  window: ReminderWindow,
): Promise<ReminderClaim> {
  return claimAppointmentReminder(admin, {
    appointmentId,
    channel: "sms",
    kind: smsType,
    windowStartIso: window.startIso,
    windowEndIso: window.endIso,
  });
}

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

  const sender = await resolveSenderWithinLimits(args.admin, args.studio.id);
  if (!sender.ok) {
    await alarmIfAllowlistRefused(args.studio.id, sender);
    return { ok: false, skipped: true, reason: skipReasonForSenderRefusal(sender.reason) };
  }
  const textName = await nameInText(args.admin, sender.account, args.studio);
  if (textName === null) return { ok: false, skipped: true, reason: "no_approved_sender" };
  // Constraint: before the claim, so a phone this sender never texts spends nothing and is no failure alert.
  if (!isSmsDestinationInScope(gate.normalizedPhone, smsDestinationScope(sender))) {
    return { ok: false, skipped: true, reason: "outside_sender_scope" };
  }

  const readPermission = () => checkAppointmentSmsPermission(args.admin, {
    studioId: args.studio.id,
    phone: gate.normalizedPhone,
    sender: sender.senderE164,
    rowStopAt: args.client.sms_opt_out_source === "twilio_stop" ? args.client.sms_opted_out_at : null,
    rowConsentAt: args.client.sms_consent_at ?? null,
    smsType,
    appointmentId: args.appointmentId,
  });
  const permission = await readPermission();
  if (!permission.ok) {
    return { ok: false, skipped: true, reason: permission.reason };
  }

  const stopSkip = await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender, args.phoneSuppression);
  if (stopSkip) {
    return { ok: false, skipped: true, reason: stopSkip };
  }

  if (await isSmsDestinationBlocked(args.admin, { studioId: args.studio.id, to: gate.normalizedPhone, senderE164: sender.senderE164 })) {
    return { ok: false, skipped: true, reason: "destination_blocked" };
  }

  const claim = await claimReminderSmsSend(args.admin, args.appointmentId, smsType, args.window);
  if (claim.result === "unavailable") {
    logSmsFailure({
      appointmentId: args.appointmentId,
      smsType,
      error: "reminder_claim_unavailable",
      retryable: true,
      studioId: args.studio.id,
    });
    return { ok: false, skipped: true, reason: "reminder_claim_unavailable" };
  }
  if (claim.result !== "claimed") {
    return { ok: false, skipped: true, reason: claim.result };
  }
  const held = claim.claim;
  const startsAt = held.startsAt;

  let attempt: LedgeredAttempt;
  let intakeLinkIncluded = false;
  try {
    const build = smsType === "reminder_24h" ? build24hReminderSms : build2hReminderSms;
    const body = build({
      studioName: textName,
      replyPolicy: appointmentReplyPolicy(sender),
      startsAt,
      timezone: args.timezone,
      manageUrl: smsManageUrlFor(args.studio, args.manageUrlFor(startsAt)),
      intakeUrl: args.intakeUrl ?? null,
    });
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
      recheckPermission: () => recheckBeforeSend(args.admin, args.studio.id, readPermission),
      reminder: {
        claim: held, clientId: args.clientId, timezone: args.timezone,
        recheck: async () => {
          const stopped = await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender, args.phoneSuppression);
          if (stopped) return stopped;
          if (await isSmsDestinationBlocked(args.admin, { studioId: args.studio.id, to: gate.normalizedPhone, senderE164: sender.senderE164 })) {
            return "destination_blocked";
          }
          const route = await recheckReservedSender(args.admin, args.studio.id, sender);
          if (route) return route;
          return recheckBeforeSend(args.admin, args.studio.id, readPermission);
        },
      },
      mayDispatch: args.dispatchAllowed ? (nowMs) => args.dispatchAllowed!(nowMs, startsAt) : undefined,
    });
  } catch {
    attempt = {
      result: { ok: false, error: "sms_render_failed", retryable: false, attempt: "none" },
      messageId: null,
    };
  }
  const result = attempt.result;

  const providerMayHaveIt = result.ok || result.attempt === "ambiguous";
  await recordAppointmentReminder(args.admin, held, providerMayHaveIt,
    attempt.handoff ? { uncertain: !result.ok && result.attempt === "ambiguous" } : undefined);

  await settleLedgerRow(args.admin, attempt, args.ledgerBudget);

  if (attempt.claimSkip) return { ok: false, skipped: true, reason: attempt.claimSkip };
  if (attempt.permissionSkip) {
    // Constraint: the claim was spent, so the last allowed try that ends on an unread answer is a give-up.
    if (databaseGaveNoAnswer(attempt.permissionSkip)) {
      logSmsFailure({
        appointmentId: args.appointmentId,
        smsType,
        error: attempt.permissionSkip,
        retryable: true,
        attemptNumber: await readUnsentReminderAttemptNumber(args.admin, args.studio.id, args.appointmentId, smsType),
        studioId: args.studio.id,
      });
    }
    return { ok: false, skipped: true, reason: attempt.permissionSkip };
  }
  if (!result.ok && result.error === SMS_QUIET_HOURS_DEFERRED) {
    safeLog.info(JSON.stringify({
      event: "sms_reminder_quiet_hours_deferred", smsType, appointment_id: args.appointmentId,
      studio_id: args.studio.id, timezone: args.timezone, timestamp: new Date().toISOString(),
    }));
    return { ok: false, skipped: true, reason: "quiet_hours_deferred" };
  }

  if (result.ok) {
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
    retryable: ambiguous ? false : result.retryable,
    attemptNumber,
    studioId: args.studio.id,
  });
  if (ambiguous) {
    return { ok: false, possiblySent: true, error: result.error, retryable: false, intakeLinkIncluded };
  }
  return { ok: false, error: result.error, retryable: result.retryable };
}


const LEDGER_PURPOSE: Record<SmsType, AppointmentSmsPurpose> = {
  confirmation: "appointment_confirmation",
  reminder_24h: "appointment_reminder_24h",
  reminder_2h: "appointment_reminder_2h",
};

type PermissionSkip = Extract<AppointmentSmsPermission, { ok: false }>["reason"] | "no_approved_sender" | "sender_read_failed"
  | "phone_opted_out" | "suppression_check_failed" | "destination_blocked";
type ReminderClaimSkip = "reminder_superseded" | "reminder_claim_unavailable";
type LedgeredAttempt = {
  result: SendSmsResult;
  messageId: string | null;
  permissionSkip?: PermissionSkip;
  claimSkip?: ReminderClaimSkip;
  handoff?: boolean;
};

const LEDGER_SKIP_REASON: Record<PermissionSkip, SmsSkipReason> = {
  phone_opted_out: "opted_out",
  suppression_check_failed: "suppression_check_failed",
  destination_blocked: "destination_blocked",
  stopped: "opted_out",
  permission_read_failed: "suppression_check_failed",
  invalid_phone: "invalid_phone",
  needs_fresh_consent: "no_consent",
  needs_renewed_consent: "no_consent",
  no_consent_for_purpose: "no_consent",
  no_approved_sender: "no_approved_sender",
  sender_read_failed: "sender_read_failed",
};

type UnansweredRead = "permission_read_failed" | "sender_read_failed";
const databaseGaveNoAnswer = (reason: string): reason is UnansweredRead =>
  reason === "permission_read_failed" || reason === "sender_read_failed";

// Security: resolve the original route again without pricing an already reserved text.
async function recheckReservedSender(
  admin: SupabaseClient, studioId: string, sender: ApprovedSender,
): Promise<PermissionSkip | null> {
  try {
    const now = await resolveStudioSmsSender(admin, studioId);
    if (!now.ok) return now.reason === "read_failed" ? "sender_read_failed" : "no_approved_sender";
    if (now.source !== sender.source || now.senderE164 !== sender.senderE164 ||
        now.messagingServiceSid !== sender.messagingServiceSid || !sameAccount(now.account, sender.account)) {
      return "no_approved_sender";
    }
    if (sender.source === "shared") {
      if (sender.account.owner !== "legacy" || now.account.owner !== "legacy" ||
          sender.account.countedStudio !== now.account.countedStudio ||
          (sender.account.countedStudio !== undefined && sender.account.countedStudio !== studioId)) {
        return "no_approved_sender";
      }
    }
    return null;
  } catch {
    return "sender_read_failed";
  }
}

// Constraint: a paused studio is recorded as the sender lookup records it, no approved sender.
async function recheckBeforeSend(
  admin: SupabaseClient,
  studioId: string,
  readPermission: () => Promise<AppointmentSmsPermission>,
): Promise<PermissionSkip | null> {
  const [latest, pause] = await Promise.all([readPermission(), readStudioSmsPauseState(admin, studioId)]);
  if (!latest.ok) return latest.reason;
  if (pause === "not_paused") return null;
  return pause === "paused" ? "no_approved_sender" : "sender_read_failed";
}

export const LEDGER_STEP_BOUND_MS = 5_000;

export const LEDGER_RUN_BUDGET_MS = 5_000;

export type LedgerBudget = { remainingMs: number };

export function createLedgerBudget(): LedgerBudget {
  return { remainingMs: LEDGER_RUN_BUDGET_MS };
}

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

async function sendWithLedgerRow(args: {
  admin: SupabaseClient;
  studioId: string;
  appointmentId: string;
  smsType: SmsType;
  to: string;
  body: string;
  sender: ApprovedSender;
  budget?: LedgerBudget;
  recheckPermission: () => Promise<PermissionSkip | null>;
  recheckConfirmation?: () => Promise<PermissionSkip | null>;
  reminder?: {
    claim: HeldReminderClaim;
    clientId: string;
    timezone: string;
    recheck: () => Promise<PermissionSkip | null>;
  };
  mayDispatch?: (nowMs: number) => boolean;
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
  const mayProceed = await noteSmsSendDestination(args.admin, {
    messageId, to: args.to, senderE164: args.sender.senderE164, account: args.sender.account,
  });
  // Security: a STOP or a studio pause can land during ledger I/O, so both are read again before the provider.
  const permissionSkip = mayProceed ? await args.recheckPermission() : "permission_read_failed";
  if (permissionSkip) {
    return {
      result: { ok: false, error: permissionSkip, retryable: databaseGaveNoAnswer(permissionSkip), attempt: "none" },
      messageId,
      permissionSkip,
    };
  }
  const reminder = args.reminder;
  const skip: Pick<LedgeredAttempt, "claimSkip" | "permissionSkip" | "handoff"> = {};
  const current = (currency: "current" | "superseded" | "unavailable") => {
    if (currency === "current") return true;
    skip.claimSkip = currency === "superseded" ? "reminder_superseded" : "reminder_claim_unavailable";
    return false;
  };
  if (reminder && !current(await reminderClaimIsCurrent(args.admin, reminder.claim))) {
    return { result: { ok: false, error: skip.claimSkip!, retryable: skip.claimSkip === "reminder_claim_unavailable", attempt: "none" }, messageId, ...skip };
  }
  const quiet = (): LedgeredAttempt => ({
    result: { ok: false, error: SMS_QUIET_HOURS_DEFERRED, retryable: true, attempt: "none" }, messageId, ...skip,
  });
  const allowedNow = () => !args.mayDispatch || args.mayDispatch(Date.now());
  if (!allowedNow()) return quiet();
  let deferred = false;
  // Security: recheck consent after budget reservation and quiet hours after the handoff reply.
  const beforeDispatch = reminder ? async () => {
    const denied = await reminder.recheck();
    if (denied) {
      skip.permissionSkip = denied;
      return false;
    }
    const authorized = await beginReminderHandoff(args.admin, reminder.claim, {
      studioId: args.studioId, clientId: reminder.clientId, destination: args.to,
      sender: args.sender.senderE164,
      sharedRoute: args.sender.source === "shared" && args.sender.account.owner === "legacy"
        ? (args.sender.account.countedStudio === undefined ? "listed" : "counted") : undefined,
      timezone: reminder.timezone, intakeOnly: false,
    });
    if (!current(authorized)) return false;
    skip.handoff = true;
    deferred = !allowedNow();
    return !deferred;
  } : args.recheckConfirmation ? async () => {
    if (!args.recheckConfirmation) return false;
    const denied = await args.recheckConfirmation();
    if (denied) skip.permissionSkip = denied;
    return denied === null;
  } : undefined;
  let result: SendSmsResult;
  try {
    result = await sendSmsSafely({
      account: args.sender.account,
      appointmentPurpose: LEDGER_PURPOSE[args.smsType],
      to: args.to,
      body: args.body,
      messagingServiceSid: args.sender.messagingServiceSid,
      from: args.sender.senderE164,
      destinations: smsDestinationScope(args.sender),
      statusCallbackUrl: messageId ? smsStatusCallbackUrl(messageId) : null,
      ...(beforeDispatch ? { beforeDispatch } : {}),
    });
  } catch (error) {
    if (!skip.handoff) throw error;
    result = { ok: false, error: "twilio_network", retryable: false, attempt: "ambiguous" };
  }
  if (deferred) return quiet();
  await noteProviderOptOut(args.admin, args.to, result, args.sender.senderE164);
  return { result, messageId, ...skip };
}

async function settleLedgerRow(
  admin: SupabaseClient,
  attempt: LedgeredAttempt,
  budget?: LedgerBudget,
): Promise<void> {
  if (attempt.messageId) {
    const messageId = attempt.messageId;
    await boundedLedgerStep(
      "settle",
      () => settleSmsMessage(admin, messageId, attempt.claimSkip
        ? { outcome: "skipped", skipReason: attempt.claimSkip }
        : attempt.permissionSkip
        ? { outcome: "skipped", skipReason: LEDGER_SKIP_REASON[attempt.permissionSkip] }
        : settleOutcomeForSend(attempt.result)),
      null,
      budget,
    );
  }
}


type SendOneArgs = {
  admin: SupabaseClient;
  appointmentId: string;
  smsType: SmsType;
  studio: ConsentGateInput["studio"];
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & Pick<ConsentGateInput["client"], "sms_opt_out_source">;
  buildBody: (normalizedPhone: string, smsStudioName: string, replyPolicy: AppointmentReplyPolicy) => string;
  to: (normalizedPhone: string) => string;
  phoneSuppression?: PhoneSuppressionRead;
};

const CLAIM_RETRY_DELAY_MS = 500;

// Constraint: a claim with a lost answer may have been written, so "not_claimed" after it proves no send.
async function claimSmsSendWithRetry(args: SendOneArgs): Promise<"claimed" | "not_claimed" | "unavailable"> {
  const first = await claimSmsSend(args.admin, args.appointmentId, args.smsType);
  if (first !== "unavailable") return first;
  await new Promise((resolve) => setTimeout(resolve, CLAIM_RETRY_DELAY_MS));
  const second = await claimSmsSend(args.admin, args.appointmentId, args.smsType);
  return second === "claimed" ? "claimed" : "unavailable";
}

const NOT_SENT_ALERT_BOUND_MS = 3_000;

// Constraint: nothing sends this text later, so the alert is awaited, not left running past the response.
async function alertDatabaseKeptTextBack(
  args: SendOneArgs,
  reason: "claim_unavailable" | "suppression_check_failed" | UnansweredRead,
): Promise<void> {
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "warning",
      event: "sms_send_failed",
      message: `SMS ${smsTypeForLog(args.smsType)} was not sent by this run: a check that must pass before the send could not be read, or the studio's texts are held back (alert texts_held_unchecked). It is not retried.`,
      studioId: args.studio.id ?? null,
      appointmentId: args.appointmentId,
      route: "lib/sms/send-appointment",
      safeDetails: { sms_type: smsTypeForLog(args.smsType), reason },
    }, { signal: AbortSignal.timeout(NOT_SENT_ALERT_BOUND_MS) });
  } catch { }
}

async function sendOne(args: SendOneArgs): Promise<SmsSendResult> {
  const gate = passesConsentGate({
    studio: args.studio,
    client: args.client,
    smsType: args.smsType,
  });
  if (!gate.ok) {
    return { ok: false, skipped: true, reason: gate.reason };
  }

  const fence = outboundSmsFence();
  if (!fence.allowed) {
    return { ok: false, skipped: true, reason: fence.reason };
  }

  const sender = await resolveSenderWithinLimits(args.admin, args.studio.id);
  if (!sender.ok) {
    await alarmIfAllowlistRefused(args.studio.id, sender);
    const reason = skipReasonForSenderRefusal(sender.reason);
    if (reason === "sender_read_failed") await alertDatabaseKeptTextBack(args, reason);
    return { ok: false, skipped: true, reason };
  }
  const textName = await nameInText(args.admin, sender.account, args.studio);
  if (textName === null) return { ok: false, skipped: true, reason: "no_approved_sender" };
  // Constraint: before the claim, so a phone this sender never texts spends nothing and is no failure alert.
  if (!isSmsDestinationInScope(gate.normalizedPhone, smsDestinationScope(sender))) {
    return { ok: false, skipped: true, reason: "outside_sender_scope" };
  }

  const readPermission = () => checkAppointmentSmsPermission(args.admin, {
    studioId: args.studio.id,
    phone: gate.normalizedPhone,
    sender: sender.senderE164,
    rowStopAt: args.client.sms_opt_out_source === "twilio_stop" ? args.client.sms_opted_out_at : null,
    rowConsentAt: args.client.sms_consent_at ?? null,
    smsType: args.smsType,
    appointmentId: args.appointmentId,
  });
  const permission = await readPermission();
  if (!permission.ok) {
    if (permission.reason === "permission_read_failed") await alertDatabaseKeptTextBack(args, permission.reason);
    return { ok: false, skipped: true, reason: permission.reason };
  }

  const stopSkip = await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender, args.phoneSuppression);
  if (stopSkip) {
    if (stopSkip === "suppression_check_failed") await alertDatabaseKeptTextBack(args, stopSkip);
    return { ok: false, skipped: true, reason: stopSkip };
  }

  if (await isSmsDestinationBlocked(args.admin, { studioId: args.studio.id, to: gate.normalizedPhone, senderE164: sender.senderE164 })) {
    return { ok: false, skipped: true, reason: "destination_blocked" };
  }

  const claim = await claimSmsSendWithRetry(args);
  if (claim === "unavailable") {
    await alertDatabaseKeptTextBack(args, "claim_unavailable");
    return { ok: false, skipped: true, reason: "claim_unavailable" };
  }
  if (claim !== "claimed") {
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
    const body = args.buildBody(gate.normalizedPhone, textName, appointmentReplyPolicy(sender));
    const to = args.to(gate.normalizedPhone);
    attempt = await sendWithLedgerRow({
      admin: args.admin,
      studioId: args.studio.id,
      appointmentId: args.appointmentId,
      smsType: args.smsType,
      to,
      body,
      sender,
      recheckPermission: () => recheckBeforeSend(args.admin, args.studio.id, readPermission),
      recheckConfirmation: async () => {
        const stopped = await phoneWideStopSkip(args.admin, gate.normalizedPhone, sender, args.phoneSuppression);
        if (stopped) return stopped;
        if (await isSmsDestinationBlocked(args.admin, { studioId: args.studio.id, to: gate.normalizedPhone, senderE164: sender.senderE164 })) {
          return "destination_blocked";
        }
        const route = await recheckReservedSender(args.admin, args.studio.id, sender);
        if (route) return route;
        return recheckBeforeSend(args.admin, args.studio.id, readPermission);
      },
    });
    const result = attempt.result;
    success = result.ok;
    if (result.ok) {
      outcome = { ok: true, messageSid: result.messageSid };
    } else if (attempt.permissionSkip) {
      outcome = { ok: false, skipped: true, reason: attempt.permissionSkip };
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
  if (attempt) await settleLedgerRow(args.admin, attempt);
  if (attempt?.permissionSkip && databaseGaveNoAnswer(attempt.permissionSkip)) await alertDatabaseKeptTextBack(args, attempt.permissionSkip);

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
