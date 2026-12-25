import { loadReminderChoices } from "@/lib/portal/reminder-preferences";
import { NextResponse } from "next/server";
import { clientDeliveryEmail } from "@/lib/clients/delivery-email";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { detectReminderAuthorityMode, type ReminderAuthorityMode } from "@/lib/email/reminder-authority-mode";
import {
  sendAppointmentReminderOperation,
  logEmailFailure,
  send24hReminderToClient,
  send2hReminderToClient,
  sendIntakeReminderToClient,
  type ClaimableEmailType,
  type EmailSendResult,
} from "@/lib/email/send-appointment";
import { sendStudioContact } from "@/lib/email/render/send-data";
import {
  generateIntakeLinkUrl,
  stampIntakeLinkIssued,
} from "@/lib/intake/queries";
import {
  createLedgerBudget,
  send24hReminderSmsToClient,
  send2hReminderSmsToClient,
  type LedgerBudget,
} from "@/lib/sms/send-appointment";
import {
  buildTreatmentTimeLine,
  getTreatmentTimeContextForEmail,
} from "@/lib/treatment-time/queries";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";
import type { Appointment, Client, Service, Studio } from "@/lib/types/database";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { claimAppointmentReminder, recordAppointmentReminder, reminderClaimIsCurrent } from "@/lib/reminders/appointment-reminder-claim";
import { createUpstashReminderScanCoordinator, runReminderScanBatch, ReminderScanReadFailure, type ReminderScanPass, type ReminderScanCursor } from "@/lib/cron/reminder-scan-coordinator";
import { recordReminderRunSuccess } from "@/lib/cron/reminder-heartbeat";
import { reminderWindowIso } from "@/lib/cron/reminder-schedule";
import { clientMayReceiveSmsReminder } from "@/lib/cron/sms-reminder-eligibility";
import { decideReminderSend, describeReminderPlan, dueStartRanges, reminderDispatchAllowed, smsReminderScanWindowIso } from "@/lib/sms/reminder-quiet-hours";
import { studioClosedByHone } from "@/lib/booking/client-self-service-policy";
import { isTextablePhone } from "@/lib/sms/phone";
import { safeLog } from "@/lib/logging/safe-log";
import { FALLBACK_DUE_COLUMN, SMS_PRE_PROVIDER_ERRORS, fallbackStampCurrent, reminderEmailHeldForText, reminderFallbackOn, reminderTextAttempted, reminderTextRefused } from "@/lib/messages/channel-mode";
import { emailRefusedConfirmation } from "@/lib/messages/refused-confirmation";
import { buildReminderCandidateQuery, MAX_ATTEMPTS, PER_RUN_LIMIT, REMINDER_FALLBACK_SELECT, scopedDueFilter, SMS_DUE_FILTER_MAX_CHARS, type SentColumn, type AttemptsColumn, type SmsDueScope } from "@/lib/cron/reminder-candidate-query";
import {
  recoverLeadAlertsOnReminderTrigger,
  REMINDER_TRIGGER_LEAD_ALERT_REPORT_MS,
} from "@/lib/platform-leads/alert-delivery";

type Joined = Appointment & {
  service: Pick<Service, "name" | "default_duration_minutes" | "pre_care_instructions"> | null;
  studio: Studio | null;
  client: Pick<
    Client,
    "name" | "email" | "pending_email" | "phone" | "sms_consent_at" | "sms_opted_out_at" | "sms_opt_out_source" | "archived_at"
  > | null;
  practitioner: { display_name: string | null; email: string | null } | null;
};

function pickRel<T>(v: T | T[] | null): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

const STUDIO_ZONE_PAGE = 1000;
const STUDIO_ZONE_MAX_PAGES = 20;
const INVALID_ZONE_EVENT = "sms_reminder_studio_timezone_invalid";

async function loadSmsDueScopes(kind: "24h" | "2h", nowMs: number, signal: AbortSignal): Promise<{ scopes: SmsDueScope[] | undefined; invalidStudioIds: string[]; filterTooLarge?: true }> {
  const window = smsReminderScanWindowIso(kind, nowMs);
  const admin = createAdminClient();
  const toggle = kind === "24h" ? "send_24h_sms_reminders" : "send_2h_sms_reminders";
  const zones = new Map<string, string[]>();
  for (let page = 0; ; page++) {
    if (page === STUDIO_ZONE_MAX_PAGES) return { scopes: undefined, invalidStudioIds: [] };
    const { data, error } = await admin.from("studios").select("id, timezone").eq(toggle, true)
      .order("id", { ascending: true }).range(page * STUDIO_ZONE_PAGE, (page + 1) * STUDIO_ZONE_PAGE - 1).abortSignal(signal);
    if (error) return { scopes: undefined, invalidStudioIds: [] };
    const rows = (data ?? []) as Array<{ id: string; timezone: string | null }>;
    for (const row of rows) zones.set(row.timezone ?? "", [...(zones.get(row.timezone ?? "") ?? []), row.id]);
    if (rows.length < STUDIO_ZONE_PAGE) break;
  }
  const byRanges = new Map<string, SmsDueScope>();
  const invalidStudioIds: string[] = [];
  for (const [zone, ids] of zones) {
    const ranges = zone ? dueStartRanges(kind, zone, nowMs, Date.parse(window.startIso), Date.parse(window.endIso)) : null;
    if (!ranges) { invalidStudioIds.push(...ids); continue; }
    if (!ranges.length) continue;
    const key = JSON.stringify(ranges);
    const scope = byRanges.get(key);
    if (scope) scope.studioIds.push(...ids);
    else byRanges.set(key, { studioIds: [...ids], ranges });
  }
  const scopes = [...byRanges.values()];
  if ((scopedDueFilter(scopes, null)?.length ?? 0) > SMS_DUE_FILTER_MAX_CHARS) {
    safeLog.warn(JSON.stringify({ event: "sms_reminder_due_filter_too_large", reminder_kind: kind, studio_count: scopes.reduce((n, s) => n + s.studioIds.length, 0) }));
    return { scopes: undefined, invalidStudioIds, filterTooLarge: true };
  }
  return { scopes, invalidStudioIds };
}

async function alertInvalidStudioZones(studioIds: string[], nowMs: number): Promise<void> {
  const ids = studioIds.slice(0, 20);
  safeLog.warn(JSON.stringify({ event: INVALID_ZONE_EVENT, studio_ids: ids, studio_count: studioIds.length }));
  if (nowMs % (24 * 60 * 60_000) >= 15 * 60_000) return;
  for (const studioId of ids) {
    try {
      await recordOpsAlert({
        severity: "warning", event: INVALID_ZONE_EVENT,
        message: "A studio with SMS reminders on has a missing or unrecognised time zone; its SMS reminders are held until it is fixed.",
        route: "/api/cron/appointment-reminders", safeDetails: { reason: "invalid_timezone", studio_id: studioId },
      });
    } catch { }
  }
}

async function loadAppointmentsForWindow(opts: {
  startIso: string;
  endIso: string;
  notSentColumn: SentColumn;
  attemptsColumn: AttemptsColumn;
  after: ReminderScanCursor | null;
  limit: number;
  signal: AbortSignal;
  dueScopes?: SmsDueScope[];
}): Promise<Joined[]> {
  const admin = createAdminClient();
  const query = buildReminderCandidateQuery(admin, opts);
  const { data, error } = await query;
  if (error) throw new ReminderScanReadFailure(error.code, opts.signal.aborted);

  return ((data ?? []) as unknown as Array<
    Appointment & {
      service: Joined["service"] | Joined["service"][] | null;
      studio: Studio | Studio[] | null;
      client: Joined["client"] | Joined["client"][] | null;
      practitioner: Joined["practitioner"] | Joined["practitioner"][] | null;
    }
  >).map((row) => ({
    ...(row as Appointment),
    service: pickRel(row.service),
    studio: pickRel(row.studio),
    client: withDeliveryEmail(pickRel(row.client)),
    practitioner: pickRel(row.practitioner),
  }));
}

function withDeliveryEmail(client: Joined["client"]): Joined["client"] {
  return client && { ...client, email: clientDeliveryEmail(client) };
}

type RunStats = {
  attempted: number;
  succeeded: number;
  failed: number;
  skipped: number;
};

type EmailRunStats = RunStats & { intakeCtaIncluded: number };

type SmsRunStats = RunStats & { intakeCtaIncluded: number };

async function alertIfReminderExhausted(opts: {
  studioId: string;
  appointmentId: string;
  emailType: ClaimableEmailType;
  attemptNumber: number;
  retryable: boolean;
  reason: "send_failed" | "missing_token";
  intakeCtaIncluded: boolean;
}): Promise<void> {
  if (opts.attemptNumber < MAX_ATTEMPTS) return;
  await recordOpsAlert({
    severity: "warning",
    event: "reminder_send_exhausted",
    message: `Appointment reminder (${opts.emailType}) exhausted ${MAX_ATTEMPTS} send attempts without success.`,
    studioId: opts.studioId,
    appointmentId: opts.appointmentId,
    route: "/api/cron/appointment-reminders",
    safeDetails: {
      reminder_type: opts.emailType,
      attempt_count: opts.attemptNumber,
      retryable: opts.retryable,
      reason: opts.reason,
      intake_cta_included: opts.intakeCtaIncluded,
    },
  });
}

async function readLatestIntake(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
  clientId: string,
  requireKnown = false,
): Promise<{ id: string; status: string } | null> {
  const { data, error } = await admin
    .from("client_intake_forms")
    .select("id, status")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (requireKnown && error) throw new Error("reminder intake state unavailable");
  return (data as { id: string; status: string } | null) ?? null;
}

async function sendReminderViaOperation(
  opts: { kind: "24h" | "2h" },
  appt: Joined,
  admin: ReturnType<typeof createAdminClient>,
  stats: EmailRunStats,
): Promise<"claim_unavailable" | void> {
  // Constraint: a closed studio sends no reminder and claims none, so one still due goes out after it reopens.
  if (studioClosedByHone(appt.studio)) { stats.skipped += 1; return; }
  const emailType: ClaimableEmailType = opts.kind === "24h" ? "reminder_24h" : "reminder_2h";
  const preferences = await loadReminderChoices(admin, appt.studio_id, appt.client_id);
  if (!preferences) return "claim_unavailable";
  if (!preferences[`email_${opts.kind}`]) {
    stats.skipped += 1;
    return;
  }
  if (reminderEmailHeldForText(appt.studio, appt, opts.kind, preferences[`sms_${opts.kind}`])) { stats.skipped += 1; return; }
  const result = await sendAppointmentReminderOperation(admin, appt.studio_id, appt.id, emailType);
  if (result.kind === "unavailable") return "claim_unavailable";
  if (result.kind === "held") { stats.skipped += 1; return; }
  stats.attempted += 1;
  if (result.observation.kind === "accepted") {
    stats.succeeded += 1;
    if (result.persistence === "recorded" && result.projection === "current" && result.intakeId) {
      await stampIntakeLinkIssued(admin, result.intakeId, { emailed: true });
      stats.intakeCtaIncluded += 1;
    }
  } else {
    stats.failed += 1;
    logEmailFailure({ appointmentId: appt.id, studioId: appt.studio_id, emailType,
      error: "email_operation_not_accepted", retryable: false, attemptNumber: result.attemptNumber });
    if (result.observation.kind === "definite_refusal") await alertIfReminderExhausted({
      studioId: appt.studio_id, appointmentId: appt.id, emailType, attemptNumber: result.attemptNumber,
      retryable: false, reason: "send_failed", intakeCtaIncluded: result.intakeId !== null });
  }
  if (result.persistence === "unconfirmed") await recordOpsAlert({
    severity: "warning", event: "reminder_email_accounting_failed",
    message: "Reminder outcome accounting is unconfirmed; automatic replay remains held.",
    studioId: appt.studio_id, appointmentId: appt.id, route: "/api/cron/appointment-reminders",
    safeDetails: { reminder_type: emailType },
  });
}

async function sendReminderPass(opts: {
  kind: "24h" | "2h";
  windowStartIso: string;
  windowEndIso: string;
}, appt: Joined, admin: ReturnType<typeof createAdminClient>, stats: EmailRunStats, appOrigin: string): Promise<"claim_unavailable" | void> {
  const attemptsColumn =
    opts.kind === "24h"
      ? "reminder_24h_send_attempts"
      : "reminder_2h_send_attempts";
  const studioToggle =
    opts.kind === "24h" ? "send_24h_reminders" : "send_2h_reminders";
  const emailType: ClaimableEmailType =
    opts.kind === "24h" ? "reminder_24h" : "reminder_2h";

  if (!appt.studio || studioClosedByHone(appt.studio)) return;
  if (!appt.client?.email) return;
  if (appt.client.archived_at) return;

  let wantsReminder =
    (appt.studio as unknown as Record<string, boolean>)[studioToggle] === true;
  let intakeEnabled = appt.studio.send_intake_reminders !== false;

  if (!wantsReminder && !intakeEnabled) return;

  if (!wantsReminder) {
    const probe = await readLatestIntake(
      admin,
      appt.studio.id,
      appt.client_id,
      true,
    );
    if (probe?.status !== "in_progress") {
      stats.skipped += 1;
      return;
    }
  }

  const preferences = await loadReminderChoices(admin, appt.studio_id, appt.client_id);
  if (!preferences) return "claim_unavailable";
  if (!preferences[`email_${opts.kind}`]) {
    stats.skipped += 1;
    return;
  }
  if (reminderEmailHeldForText(appt.studio, appt, opts.kind, preferences[`sms_${opts.kind}`])) { stats.skipped += 1; return; }
  const claimOutcome = await claimAppointmentReminder(admin, {
    appointmentId: appt.id, channel: "email", kind: emailType,
    windowStartIso: opts.windowStartIso, windowEndIso: opts.windowEndIso,
  });
  if (claimOutcome.result === "unavailable") return "claim_unavailable";
  if (claimOutcome.result !== "claimed") {
    stats.skipped += 1;
    return;
  }
  const held = claimOutcome.claim;

  const { data: fresh, error: freshError } = await admin
    .from("appointments")
    .select("status, starts_at")
    .eq("id", appt.id)
    .maybeSingle();
  if (freshError) throw new Error("reminder appointment state unavailable");
  if (!fresh || fresh.status !== "confirmed") {
    stats.skipped += 1;
    return;
  }

  const { data: liveClient, error: liveClientError } = await admin
    .from("clients")
    .select("archived_at")
    .eq("id", appt.client_id)
    .eq("studio_id", appt.studio.id)
    .maybeSingle();
  if (liveClientError) throw new Error("reminder client state unavailable");
  if (liveClient?.archived_at) {
    await recordAppointmentReminder(admin, held, false);
    stats.skipped += 1;
    return;
  }

  const currentStart = Date.parse(fresh.starts_at);
  if (
    !Number.isFinite(currentStart) ||
    currentStart !== Date.parse(appt.starts_at) ||
    currentStart < Date.parse(opts.windowStartIso) ||
    currentStart > Date.parse(opts.windowEndIso)
  ) {
    stats.skipped += 1;
    return;
  }

  // Constraint: re-read the reminder switches at send time; a switch turned off mid-run stops the send.
  const { data: liveStudio, error: liveStudioError } = await admin
    .from("studios")
    .select(`${studioToggle}, send_intake_reminders`)
    .eq("id", appt.studio.id)
    .maybeSingle();
  if (liveStudioError || !liveStudio) {
    throw new Error("reminder studio switches unavailable");
  }
  const liveSwitches = liveStudio as unknown as Record<string, boolean | null>;
  const liveWantsReminder = liveSwitches[studioToggle] === true;
  const liveIntakeEnabled = liveSwitches.send_intake_reminders !== false;
  if (wantsReminder && !liveWantsReminder) {
    wantsReminder = false;
    intakeEnabled = liveIntakeEnabled;
  }
  if (!wantsReminder && !liveIntakeEnabled) {
    await recordAppointmentReminder(admin, held, false);
    stats.skipped += 1;
    return;
  }

  const intake = intakeEnabled
    ? await readLatestIntake(admin, appt.studio.id, appt.client_id, !wantsReminder)
    : null;
  const intakeIncomplete = intake?.status === "in_progress";

  if (!wantsReminder && !intakeIncomplete) {
    await recordAppointmentReminder(admin, held, false);
    stats.skipped += 1;
    return;
  }

  stats.attempted += 1;
  const attemptNumber = (appt[attemptsColumn] as number) + 1;

  const intakeUrl =
    intakeIncomplete && intake
      ? generateIntakeLinkUrl(intake.id, appOrigin)
      : null;

  const studio = appt.studio;
  const clientName = appt.client.name;
  const clientEmail = appt.client.email;
  let dispatch: () => Promise<EmailSendResult>;

  if (wantsReminder) {
    const token = generateCancellationToken(appt.id, new Date(appt.starts_at));
    if (!token) {
      await recordAppointmentReminder(admin, held, false);
      logEmailFailure({
        appointmentId: appt.id,
        emailType,
        error: "Missing appointment token",
        retryable: false,
        attemptNumber,
      });
      await alertIfReminderExhausted({
        studioId: appt.studio.id,
        appointmentId: appt.id,
        emailType,
        attemptNumber,
        retryable: false,
        reason: "missing_token",
        intakeCtaIncluded: intakeUrl !== null,
      });
      stats.failed += 1;
      return;
    }
    const cancellationUrl = `${appOrigin}/cancel/${token}`;
    const rescheduleUrl = `${appOrigin}/reschedule/${token}`;
    const practitionerName = clientFacingPractitionerName(appt.practitioner);

    const treatmentTimeLine = appt.studio.show_treatment_time_to_clients
      ? buildTreatmentTimeLine({
          enabled: true,
          client: await loadTreatmentTimeNameFields(
            admin,
            appt.studio.id,
            appt.client_id,
            appt.client.name,
          ),
          context: await getTreatmentTimeContextForEmail(
            appt.studio.id,
            appt.client_id,
          ),
        })
      : null;
    const sendFn =
      opts.kind === "24h" ? send24hReminderToClient : send2hReminderToClient;
    dispatch = () => sendFn({
      nameReader: admin,
      appointment: appt,
      service: appt.service,
      studio,
      practitionerDisplayName: practitionerName,
      clientName,
      clientEmail,
      cancellationUrl,
      rescheduleUrl,
      treatmentTimeLine,
      intakeUrl,
    });
  } else {
    dispatch = () => sendIntakeReminderToClient({
      kind: opts.kind,
      studioId: appt.studio_id,
      appointmentId: appt.id,
      clientEmail,
      studioName: studio.name,
      studioContact: sendStudioContact(studio),
      startsAt: new Date(appt.starts_at),
      endsAt: new Date(appt.ends_at),
      durationMinutes: appt.duration_minutes,
      serviceName: appt.service?.name ?? null,
      practitionerName: clientFacingPractitionerName(appt.practitioner),
      timezone: studio.timezone,
      intakeUrl: intakeUrl as string,
      recipient: { clientId: appt.client_id, storedName: clientName, nameReader: admin },
    });
  }

  // Constraint: all preparation reads must finish before the final check for a move or cancellation.
  const currency = await reminderClaimIsCurrent(admin, held);
  if (currency !== "current") {
    await recordAppointmentReminder(admin, held, false);
    stats.skipped += 1;
    return currency === "unavailable" ? "claim_unavailable" : undefined;
  }

  const result = await dispatch();
  await recordAppointmentReminder(admin, held, result.ok);
  if (result.ok) {
    // Constraint: stamp intake-link metadata only when the sent email actually carried the link.
    if (intakeUrl && intake) {
      if (!result.alreadySent) {
        await stampIntakeLinkIssued(admin, intake.id, { emailed: true });
        stats.intakeCtaIncluded += 1;
      }
    }
    stats.succeeded += 1;
  } else {
    logEmailFailure({
      appointmentId: appt.id,
      emailType,
      error: result.error,
      retryable: result.retryable,
      attemptNumber,
      studioId: appt.studio.id,
    });
    await alertIfReminderExhausted({
      studioId: appt.studio.id,
      appointmentId: appt.id,
      emailType,
      attemptNumber,
      retryable: result.retryable,
      reason: "send_failed",
      intakeCtaIncluded: intakeUrl !== null,
    });
    stats.failed += 1;
  }

}

// Constraint: a run that could not finish the fallback work must not refresh the healthy heartbeat.
type FallbackRun = {
  failures: Set<"handover_read" | "handover_stamp" | "due_read" | "claim_unavailable" | "pass_failed" | "refused_read">;
  unstamped: Array<{ appt: Joined; kind: "24h" | "2h" }>;
};

// Constraint: appt is read before this run's claim; any earlier claim may have reached the provider.
async function handOverToEmail(admin: ReturnType<typeof createAdminClient>, appt: Joined, kind: "24h" | "2h", run: FallbackRun): Promise<void> {
  if (!reminderFallbackOn(appt.studio, kind) || reminderTextAttempted(appt, kind)) return;
  const { error } = await admin.rpc("mark_reminder_email_fallback_due", { p_appointment_id: appt.id, p_kind: kind, p_starts_at: appt.starts_at });
  if (!error) return;
  run.unstamped.push({ appt, kind });
  safeLog.warn(JSON.stringify({ event: "reminder_email_fallback_stamp_failed", reminder_kind: kind, appointment_id: appt.id }));
}

const FALLBACK_MAX_PAGES = 4;

function fallbackRow(raw: Record<string, unknown>): Joined {
  return { ...(raw as unknown as Appointment), service: pickRel(raw.service as Joined["service"]), studio: pickRel(raw.studio as Studio | null),
    client: withDeliveryEmail(pickRel(raw.client as Joined["client"])), practitioner: pickRel(raw.practitioner as Joined["practitioner"]) } as Joined;
}

// Constraint: a held email whose window closed goes by email once the client can't get the text.
async function stampPendingHandovers(admin: ReturnType<typeof createAdminClient>, kind: "24h" | "2h", scopes: SmsDueScope[] | undefined, run: FallbackRun): Promise<void> {
  if (!scopes?.length) return;
  const now = Date.now();
  const emailWindowStartIso = reminderWindowIso(kind, now).startIso;
  let after: ReminderScanCursor | null = null;
  for (let page = 0; page < FALLBACK_MAX_PAGES; page += 1) {
    const due = scopedDueFilter(scopes, after);
    if (!due) break;
    const { data, error } = await admin
      .from("appointments")
      .select(REMINDER_FALLBACK_SELECT)
      .eq("status", "confirmed")
      // Constraint: rows of a closed studio stay due, so they must not fill the pages of the open studios.
      .is("studio.hone_closed_at", null)
      .eq(`studio.reminder_${kind}_email_fallback`, true)
      .is("client.archived_at", null)
      .is(`reminder_${kind}_sent_at`, null)
      .lt(`reminder_${kind}_send_attempts`, MAX_ATTEMPTS)
      .is(`sms_reminder_${kind}_sent_at`, null)
      .eq(`sms_reminder_${kind}_send_attempts`, 0)
      .gt("starts_at", new Date(now).toISOString())
      .lt("starts_at", emailWindowStartIso)
      .or(due)
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(PER_RUN_LIMIT);
    if (error) {
      run.failures.add("handover_read");
      safeLog.warn(JSON.stringify({ event: "reminder_email_handover_read_failed", reminder_kind: kind }));
      return;
    }
    const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;
    for (const raw of rows) {
      const appt = fallbackRow(raw);
      after = { startsAt: appt.starts_at, id: appt.id };
      if (!appt.client?.email || !reminderFallbackOn(appt.studio, kind) || fallbackStampCurrent(appt, kind)) continue;
      const choices = await loadReminderChoices(admin, appt.studio_id, appt.client_id);
      if (!choices) { run.failures.add("claim_unavailable"); continue; }
      if (isTextablePhone(appt.client?.phone ?? null) && reminderEmailHeldForText(appt.studio, appt, kind, choices[`sms_${kind}`])) continue;
      await handOverToEmail(admin, appt, kind, run);
    }
    if (rows.length < PER_RUN_LIMIT) return;
  }
}

async function takeRefusedTexts(admin: ReturnType<typeof createAdminClient>, appOrigin: string, run: FallbackRun): Promise<void> {
  const { data, error } = await admin.rpc("take_refused_text_fallbacks", { p_limit: PER_RUN_LIMIT });
  if (error) {
    run.failures.add("refused_read");
    safeLog.warn(JSON.stringify({ event: "refused_text_fallback_read_failed" }));
    return;
  }
  for (const { appointment_id } of (Array.isArray(data) ? data : []) as Array<{ appointment_id: string }>) {
    const { data: raw, error: rowError } = await admin.from("appointments").select(REMINDER_FALLBACK_SELECT).eq("id", appointment_id).maybeSingle();
    if (rowError) { run.failures.add("refused_read"); continue; }
    // Constraint: a closed studio keeps its refused confirmation unclaimed, so it goes out after the studio reopens.
    if (!raw || studioClosedByHone((raw as unknown as Joined).studio)) continue;
    const outcome = await emailRefusedConfirmation(admin, fallbackRow(raw as unknown as Record<string, unknown>), appOrigin);
    if (outcome === "claim_unavailable") run.failures.add("claim_unavailable");
  }
}

async function sendFallbackEmails(
  admin: ReturnType<typeof createAdminClient>,
  emailAuthority: () => Promise<ReminderAuthorityMode>,
  statsFor: (kind: "24h" | "2h") => EmailRunStats,
  appOrigin: string,
  smsDueScopes: Record<"24h" | "2h", SmsDueScope[] | undefined>,
  run: FallbackRun,
): Promise<void> {
  // Constraint: once a claim is counted no later run can hand over, so a failed stamp is tried again here.
  for (const { appt, kind } of run.unstamped.splice(0)) await handOverToEmail(admin, appt, kind, run);
  await takeRefusedTexts(admin, appOrigin, run);
  for (const kind of ["24h", "2h"] as const) {
    await stampPendingHandovers(admin, kind, smsDueScopes[kind], run);
    const nowIso = new Date().toISOString();
    let after: { startsAt: string; id: string } | null = null;
    for (let page = 0; page < FALLBACK_MAX_PAGES; page += 1) {
      let query = admin
        .from("appointments")
        .select(REMINDER_FALLBACK_SELECT)
        .eq("status", "confirmed")
        .is("studio.hone_closed_at", null)
        .eq(`studio.reminder_${kind}_email_fallback`, true)
        .is("client.archived_at", null)
        .not(FALLBACK_DUE_COLUMN[kind], "is", null)
        .is(`reminder_${kind}_sent_at`, null)
        .lt(`reminder_${kind}_send_attempts`, MAX_ATTEMPTS)
        .gt("starts_at", nowIso)
        .order("starts_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(PER_RUN_LIMIT);
      if (after) {
        const time = JSON.stringify(after.startsAt);
        const id = JSON.stringify(after.id);
        query = query.or(`starts_at.gt.${time},and(starts_at.eq.${time},id.gt.${id})`);
      }
      const { data, error } = await query;
      if (error) {
        run.failures.add("due_read");
        safeLog.warn(JSON.stringify({ event: "reminder_email_fallback_read_failed", reminder_kind: kind }));
        break;
      }
      const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;
      for (const raw of rows) {
        const appt = fallbackRow(raw);
        after = { startsAt: appt.starts_at, id: appt.id };
        if (!reminderFallbackOn(appt.studio, kind) || !fallbackStampCurrent(appt, kind)) continue;
        const mode = await emailAuthority();
        const opts = { kind, windowStartIso: nowIso, windowEndIso: appt.starts_at };
        const outcome = mode === "operation" ? await sendReminderViaOperation(opts, appt, admin, statsFor(kind))
          : mode === "legacy" ? await sendReminderPass(opts, appt, admin, statsFor(kind), appOrigin)
          : "claim_unavailable" as const;
        if (outcome === "claim_unavailable") run.failures.add("claim_unavailable");
      }
      if (rows.length < PER_RUN_LIMIT) break;
    }
  }
}

async function sendSmsReminderPass(opts: {
  kind: "24h" | "2h";
  windowStartIso: string;
  windowEndIso: string;
  ledgerBudget: LedgerBudget;
  fallbackRun: FallbackRun;
}, appt: Joined, admin: ReturnType<typeof createAdminClient>, stats: SmsRunStats, smsAppOrigin: string): Promise<"claim_unavailable" | void> {
  const studioToggle =
    opts.kind === "24h" ? "send_24h_sms_reminders" : "send_2h_sms_reminders";

  if (!appt.studio || studioClosedByHone(appt.studio)) return;
  if (!(appt.studio as unknown as Record<string, boolean>)[studioToggle]) {
    return;
  }
  if (!appt.client) return;
  if (appt.client.archived_at) return;
  if (reminderFallbackOn(appt.studio, opts.kind) && fallbackStampCurrent(appt, opts.kind)) return;
  if (!clientMayReceiveSmsReminder(appt.client)) return;

  const quiet = decideReminderSend(opts.kind, Date.parse(appt.starts_at), appt.studio.timezone, Date.now());
  if (quiet.action === "wait") return;
  if (quiet.action === "skip") {
    await handOverToEmail(admin, appt, opts.kind, opts.fallbackRun);
    if (quiet.log) {
      stats.skipped += 1;
      safeLog.info(JSON.stringify({
        event: "sms_reminder_quiet_hours_skipped", appointment_id: appt.id, studio_id: appt.studio_id, skip_reason: quiet.reason,
        ...(quiet.plan ? describeReminderPlan(quiet.plan) : { reminder_kind: opts.kind, timezone: appt.studio.timezone }),
      }));
    }
    return;
  }
  if (quiet.plan.reason !== "in_hours") {
    safeLog.info(JSON.stringify({ event: "sms_reminder_quiet_hours_moved", appointment_id: appt.id, studio_id: appt.studio_id, ...describeReminderPlan(quiet.plan) }));
  }

  const { data: freshSms } = await admin
    .from("appointments")
    .select("status, reminder_24h_sent_at, reminder_2h_sent_at")
    .eq("id", appt.id)
    .maybeSingle();
  if (!freshSms || freshSms.status !== "confirmed") {
    stats.skipped += 1;
    return;
  }

  const smsIntake =
    appt.studio.send_intake_reminders !== false
      ? await readLatestIntake(admin, appt.studio.id, appt.client_id)
      : null;
  const smsIntakeUrl =
    smsIntake?.status === "in_progress"
      ? generateIntakeLinkUrl(smsIntake.id, smsAppOrigin)
      : null;

  const appointmentId = appt.id;
  const manageUrlFor = (startsAt: Date): string | null => {
    let manageToken: string | null;
    try {
      manageToken = generateCancellationToken(appointmentId, startsAt);
    } catch {
      manageToken = null;
    }
    return manageToken ? `${smsAppOrigin}/manage/${manageToken}` : null;
  };

  const { data: recipient, error: recipientError } = await admin
    .from("appointments")
    .select("status, client_id, client:clients(phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source, archived_at), studio:studios(send_24h_sms_reminders, send_2h_sms_reminders)")
    .eq("id", appt.id)
    .eq("studio_id", appt.studio.id)
    .maybeSingle();
  const current = recipient as unknown as {
    status: string;
    client_id: string;
    client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at" | "sms_opt_out_source" | "archived_at"> | Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at" | "sms_opt_out_source" | "archived_at">[] | null;
    studio: Pick<Studio, "send_24h_sms_reminders" | "send_2h_sms_reminders"> | Pick<Studio, "send_24h_sms_reminders" | "send_2h_sms_reminders">[] | null;
  } | null;
  const currentClient = pickRel(current?.client ?? null);
  const currentStudio = pickRel(current?.studio ?? null);
  if (
    recipientError || !currentClient || !currentStudio ||
    current?.status !== "confirmed" || current.client_id !== appt.client_id ||
    currentClient.archived_at
  ) {
    stats.skipped += 1;
    return;
  }

  const preferences = await loadReminderChoices(admin, appt.studio_id, appt.client_id);
  if (!preferences) return "claim_unavailable";
  if (!preferences[`sms_${opts.kind}`]) {
    // Constraint: the studio mode picks the channels; the client's own reminder choice always wins.
    await handOverToEmail(admin, appt, opts.kind, opts.fallbackRun);
    stats.skipped += 1;
    return;
  }
  // Constraint: in fallback mode one reminder goes by one channel; an email already sent ends it.
  if (reminderFallbackOn(appt.studio, opts.kind) && freshSms[`reminder_${opts.kind}_sent_at`]) {
    stats.skipped += 1;
    return;
  }
  // Constraint: hand over a number no text can reach before the claim, while a failed stamp can still be retried.
  if (reminderFallbackOn(appt.studio, opts.kind) && !isTextablePhone(currentClient.phone)) {
    await handOverToEmail(admin, appt, opts.kind, opts.fallbackRun);
    stats.skipped += 1;
    return;
  }
  const sendFn =
    opts.kind === "24h"
      ? send24hReminderSmsToClient
      : send2hReminderSmsToClient;
  const result = await sendFn({
    admin,
    appointmentId: appt.id,
    window: { startIso: appt.starts_at, endIso: appt.starts_at },
    timezone: appt.studio.timezone,
    studio: { ...appt.studio, ...currentStudio },
    client: currentClient,
    manageUrlFor,
    intakeUrl: smsIntakeUrl,
    ledgerBudget: opts.ledgerBudget,
    dispatchAllowed: (nowMs, startsAt) => reminderDispatchAllowed(opts.kind, startsAt.getTime(), appt.studio!.timezone, nowMs),
  });
  let linkMayHaveGone = false;
  if (result.ok) {
    stats.attempted += 1;
    stats.succeeded += 1;
    linkMayHaveGone = result.intakeLinkIncluded;
  } else if (result.skipped) {
    if (result.reason === "reminder_claim_unavailable") return "claim_unavailable";
    if (reminderTextRefused(result.reason)) await handOverToEmail(admin, appt, opts.kind, opts.fallbackRun);
    // Constraint: a deferred claim never reached the provider; hand over once no send time is left.
    else if (result.reason === "quiet_hours_deferred" && decideReminderSend(opts.kind, Date.parse(appt.starts_at), appt.studio.timezone, Date.now()).action === "skip") {
      await handOverToEmail(admin, appt, opts.kind, opts.fallbackRun);
    }
    stats.skipped += 1;
  } else {
    stats.attempted += 1;
    stats.failed += 1;
    linkMayHaveGone = result.possiblySent === true && result.intakeLinkIncluded;
    if (result.possiblySent !== true && SMS_PRE_PROVIDER_ERRORS.has(result.error)) await handOverToEmail(admin, appt, opts.kind, opts.fallbackRun);
  }
  // Constraint: stamp intake-link metadata only when the sent SMS actually carried the link.
  if (linkMayHaveGone && smsIntake) {
    await stampIntakeLinkIssued(admin, smsIntake.id, { emailed: false });
    stats.intakeCtaIncluded += 1;
  }

}

const RECOVERY_DEADLINE_MS = 50_000;
const RECOVERY_MIN_BUDGET_MS = 3_000;

async function runLeadAlertRecovery(startedAt: number) {
  try {
    const left = RECOVERY_DEADLINE_MS - (Date.now() - startedAt) - REMINDER_TRIGGER_LEAD_ALERT_REPORT_MS;
    if (left < RECOVERY_MIN_BUDGET_MS) return { ran: false as const, reason: "no_time" as const };
    const out = await recoverLeadAlertsOnReminderTrigger({}, { maxBudgetMs: left });
    return out.ran
      ? {
          ran: true as const,
          ok: out.summary.ok,
          drained: out.summary.drained,
          attempted: out.summary.attempted,
          accepted: out.summary.accepted,
          failed: out.summary.failed,
          expired: out.summary.expired,
          unknown: out.summary.unknown,
          timed_out: out.summary.timedOut,
        }
      : { ran: false as const, reason: out.reason };
  } catch {
    return { ran: false as const, reason: "threw" as const };
  }
}

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  let failureStage: "setup" | "scan" | "heartbeat" = "setup";
  try {
    const freshStats = (): EmailRunStats => ({ attempted: 0, succeeded: 0, failed: 0, skipped: 0, intakeCtaIncluded: 0 });
    const reminder_24h = freshStats();
    const reminder_2h = freshStats();
    const sms_reminder_24h = freshStats();
    const sms_reminder_2h = freshStats();
    const statsByPass: Record<ReminderScanPass, EmailRunStats> = { email24h: reminder_24h, email2h: reminder_2h, sms24h: sms_reminder_24h, sms2h: sms_reminder_2h };
    const admin = createAdminClient();
    const appOrigin = getRequiredAppOrigin();
    const ledgerBudget = createLedgerBudget();
    const fallbackRun: FallbackRun = { failures: new Set(), unstamped: [] };
    let emailAuthorityRead: Promise<ReminderAuthorityMode> | null = null;
    const emailAuthority = (): Promise<ReminderAuthorityMode> => {
      emailAuthorityRead ??= detectReminderAuthorityMode(admin).then(async (mode) => {
        if (mode === "unavailable") {
          try {
            await recordOpsAlert({
              severity: "warning", event: "reminder_email_authority_unavailable",
              message: "The reminder email authority could not be determined; email reminders are held this run.",
              route: "/api/cron/appointment-reminders", safeDetails: { reason: "authority_probe_inconclusive" },
            });
          } catch {}
        }
        return mode;
      });
      return emailAuthorityRead;
    };
    failureStage = "scan";
    const smsDueScopes: Record<"24h" | "2h", SmsDueScope[] | undefined> = { "24h": undefined, "2h": undefined };
    const invalidZoneStudios = new Set<string>();
    for (const kind of ["24h", "2h"] as const) {
      let filterTooLarge = false;
      try {
        const loaded = await loadSmsDueScopes(kind, Date.now(), AbortSignal.timeout(5_000));
        smsDueScopes[kind] = loaded.scopes;
        filterTooLarge = loaded.filterTooLarge === true;
        loaded.invalidStudioIds.forEach((id) => invalidZoneStudios.add(id));
      } catch { }
      if (!smsDueScopes[kind] && !filterTooLarge) safeLog.warn(JSON.stringify({ event: "sms_reminder_studio_read_failed", reminder_kind: kind }));
    }
    if (invalidZoneStudios.size) await alertInvalidStudioZones([...invalidZoneStudios], Date.now());
    const heldPasses = new Set((["24h", "2h"] as const).filter((k) => !smsDueScopes[k]).map((k) => `sms${k}` as const));
    const batch = await runReminderScanBatch({
      coordinator: createUpstashReminderScanCoordinator(),
      held: heldPasses,
      fresh: new Set(["sms24h", "sms2h"] as const),
      readPage: async (pass, page, signal) => {
        const kind = pass.endsWith("24h") ? "24h" : "2h";
        const prefix = pass.startsWith("sms") ? "sms_" : "";
        const dueScopes = prefix ? smsDueScopes[kind] : undefined;
        if (prefix && !dueScopes?.length) return [];
        return loadAppointmentsForWindow({
          ...page, signal, dueScopes,
          notSentColumn: (prefix + "reminder_" + kind + "_sent_at") as SentColumn,
          attemptsColumn: (prefix + "reminder_" + kind + "_send_attempts") as AttemptsColumn,
        });
      },
      handle: async (pass, appt, window) => {
        const kind = pass.endsWith("24h") ? "24h" : "2h";
        const stats = statsByPass[pass];
        const attemptedBefore = stats.attempted;
        const opts = { kind, windowStartIso: window.startIso, windowEndIso: window.endIso } as const;
        const unavailable = pass.startsWith("sms")
          ? await sendSmsReminderPass({ ...opts, ledgerBudget, fallbackRun }, appt, admin, stats, appOrigin)
          : await (async () => {
              const mode = await emailAuthority();
              return mode === "operation"
                ? sendReminderViaOperation(opts, appt, admin, stats)
                : mode === "legacy"
                  ? sendReminderPass(opts, appt, admin, stats, appOrigin)
                  : "claim_unavailable" as const;
            })();
        return {
          kind: unavailable === "claim_unavailable" ? "claim_unavailable" : stats.attempted > attemptedBefore ? "processed" : "skipped",
          attempted: stats.attempted > attemptedBefore,
        };
      },
    });
    try {
      await sendFallbackEmails(admin, emailAuthority, (kind) => (kind === "24h" ? reminder_24h : reminder_2h), appOrigin, smsDueScopes, fallbackRun);
    } catch {
      fallbackRun.failures.add("pass_failed");
      safeLog.warn(JSON.stringify({ event: "reminder_email_fallback_pass_failed" }));
    }
    if (fallbackRun.unstamped.length) fallbackRun.failures.add("handover_stamp");
    if (fallbackRun.failures.size) {
      try {
        await recordOpsAlert({
          severity: "warning", event: "reminder_email_fallback_incomplete",
          message: "Some reminders that should go by email instead of text could not be checked or sent this run.",
          route: "/api/cron/appointment-reminders", safeDetails: { failure_reasons: [...fallbackRun.failures].sort() },
        });
      } catch {}
    }
    if (batch.readRetry?.recovered && batch.kind === "complete" && !batch.coverageUnconfirmed) {
      try {
        await recordOpsAlert({
          severity: "warning", event: "reminder_read_timeout",
          message: "A reminder candidate read timed out before a bounded retry recovered. Check scheduler progress.",
          route: "/api/cron/appointment-reminders",
          safeDetails: { failure_stage: "read", failure_category: "read_timeout",
            read_timeouts: batch.readRetry.timeouts, read_retries: batch.readRetry.attempted ? 1 : 0,
            read_retry_recovered: true, candidate_queries: batch.queries },
        });
      } catch {}
    }
    if (batch.kind !== "complete" || batch.coverageUnconfirmed) {
      try {
        await recordOpsAlert({
          severity: batch.kind === "unavailable" ? "critical" : "warning",
          event: batch.kind === "unavailable" ? "cron_route_failed" : "reminder_scan_incomplete",
          message: "Reminder scan incomplete. Check scheduler progress before retrying work.",
          route: "/api/cron/appointment-reminders",
          safeDetails: {
            reason: batch.reason, ...(batch.heldPasses ? { held_passes: batch.heldPasses } : {}), candidates_scanned: batch.scanned, candidate_queries: batch.queries,
            attempted: batch.attempted, coverage_unconfirmed: batch.coverageUnconfirmed,
            ...(batch.readRetry ? { read_timeouts: batch.readRetry.timeouts,
              read_retries: batch.readRetry.attempted ? 1 : 0,
              read_retry_recovered: batch.readRetry.recovered } : {}),
            ...(batch.failure ? {
              failure_stage: batch.failure.stage, failure_category: batch.failure.category,
              ...(batch.failure.sqlState ? { sql_state: batch.failure.sqlState } : {}),
            } : {}),
          },
        });
      } catch {}
    }
    if (batch.kind !== "complete" || batch.coverageUnconfirmed || fallbackRun.failures.size) {
      const lead_alerts = await runLeadAlertRecovery(startedAt);
      return NextResponse.json(
        { ok: false, error: "cron_failed", lead_alerts },
        { status: 500 },
      );
    }

    failureStage = "heartbeat";
    await recordReminderRunSuccess({
      at: new Date().toISOString(),
      invokedAt: new Date(startedAt).toISOString(),
      durationMs: Date.now() - startedAt,
      emailAttempted: reminder_24h.attempted + reminder_2h.attempted,
      emailSucceeded: reminder_24h.succeeded + reminder_2h.succeeded,
      emailFailed: reminder_24h.failed + reminder_2h.failed,
      smsAttempted: sms_reminder_24h.attempted + sms_reminder_2h.attempted,
      smsSucceeded: sms_reminder_24h.succeeded + sms_reminder_2h.succeeded,
      smsFailed: sms_reminder_24h.failed + sms_reminder_2h.failed,
    });

    const lead_alerts = await runLeadAlertRecovery(startedAt);

    return NextResponse.json({
      ok: true,
      reminder_24h,
      reminder_2h,
      sms_reminder_24h,
      sms_reminder_2h,
      lead_alerts,
    });
  } catch {
    // Security: rejection values may hold private data or hostile getters; never inspect them.
    try {
      await recordOpsAlert({
        severity: "critical",
        event: "cron_route_failed",
        message: "Reminder run failed. Check scheduler progress before retrying work.",
        route: "/api/cron/appointment-reminders",
        safeDetails: {
          duration_ms: Date.now() - startedAt,
          failure_stage: failureStage,
          failure_category: failureStage === "setup" ? "setup_failed"
            : failureStage === "heartbeat" ? "heartbeat_failed" : "scan_failed",
        },
      });
    } catch {}
    const lead_alerts = await runLeadAlertRecovery(startedAt);
    return NextResponse.json(
      { ok: false, error: "cron_failed", lead_alerts },
      { status: 500 },
    );
  }
}
