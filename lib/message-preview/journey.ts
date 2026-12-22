import { isBookableByNewClient } from "@/lib/booking/consultation";
import { parseBookingIntakePolicy } from "@/lib/booking/card-slot-contract";
import { clientSelfServicePolicyFromStudio, studioManagesAppointments } from "@/lib/booking/client-self-service-policy";
import type { NewClientAdmissionMode } from "@/lib/booking/new-client-admission";
import { MAX_ATTEMPTS } from "@/lib/cron/reminder-candidate-query";
import { CRON_INTERVAL_MINUTES, REMINDER_WINDOW_MINUTES, type ReminderKind } from "@/lib/cron/reminder-schedule";
import { clientMayReceiveSmsReminder } from "@/lib/cron/sms-reminder-eligibility";
import { shouldAutoSendPostcare } from "@/app/(app)/calendar/postcare-auto-send";
import { channelMode, reminderFallbackOn } from "@/lib/messages/channel-mode";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { planReminderSend, type ReminderPlan } from "@/lib/sms/reminder-quiet-hours";
import type { BookingPath, IntakeState } from "@/lib/message-preview/choices";
import type { SmsType, Studio } from "@/lib/types/database";
import { prospectMayReceiveSms } from "@/lib/waitlist/prospect-sms-consent";

export const MESSAGE_SETTINGS = [
  "send_confirmation_emails",
  "send_confirmation_sms",
  "send_24h_reminders",
  "send_24h_sms_reminders",
  "send_2h_reminders",
  "send_2h_sms_reminders",
  "send_intake_reminders",
  "send_waitlist_invitation_sms",
  "booking_intake_policy",
  "booking_steps_v6_enabled",
  "postcare_delivery_mode",
  "postcare_aftercare_text",
  "client_cancellation_enabled",
  "client_reschedule_enabled",
  "confirmation_email_fallback",
  "reminder_24h_email_fallback",
  "reminder_2h_email_fallback",
  "send_card_declined_email",
] as const satisfies ReadonlyArray<keyof Studio>;

export type JourneyStudio = Pick<Studio, "id" | "timezone" | (typeof MESSAGE_SETTINGS)[number]> & {
  client_portal_enabled?: unknown;
  studio_managed_appointments?: unknown;
};

export type JourneyInput = {
  studio: JourneyStudio;
  admission: NewClientAdmissionMode | "unknown";
  invitedMayBook: boolean;
  service: { name: string; modality: string | null; hasPreCare: boolean };
  path: BookingPath;
  startsAtMs: number;
  nowMs: number;
  intake: IntakeState;
  agreedToTexts: boolean;
  textsHeld: boolean;
  canAsk: { toSign: boolean; recordedReceipt: boolean };
};

export type ClosedPath = "studio_managed" | "new_clients_waitlist" | "new_clients_closed" | "admission_unknown" | "portal_off" | "consultation_first" | "time_passed";

export type NotSentReason =
  | "switch_off"
  | "no_consent"
  | "texts_held"
  | "never_by_text"
  | "nobody_told"
  | "quiet_hours"
  | "time_zone"
  | "too_late"
  | "no_aftercare_text"
  | "not_offered"
  | "waitlist_not_open"
  | "client_cannot_move"
  | "client_cannot_cancel";

export type SendWindow = { firstMs: number; lastMs: number };

export type Channel =
  | { kind: "goes"; window: SendWindow | null; moved: "later" | "earlier" | null }
  | { kind: "backup" }
  | { kind: "press"; reason: "consultation" | null }
  | { kind: "not_sent"; reason: NotSentReason };

export type StepId =
  | "waitlist_join"
  | "waitlist_invitation"
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  | "aftercare"
  | "card_receipt"
  | "card_declined"
  | "studio_moves"
  | "client_moves"
  | "studio_cancels"
  | "client_cancels"
  | "no_show"
  | "intake_request"
  | "consent_request"
  | "recorded_receipt";

export type JourneyStep = {
  id: StepId;
  email: Channel;
  text: Channel;
  emailIsIntakeOnly: boolean;
  carriesIntake: boolean;
  carriesPreCare: boolean;
  formDoneFirst: boolean;
  textTries: number;
  clientCanTurnOff: boolean;
};

export type Journey =
  | { open: false; reason: ClosedPath }
  | { open: true; before: JourneyStep[]; after: JourneyStep[]; changes: JourneyStep[]; onRequest: JourneyStep[] };

const MINUTE = 60_000;
const TICK = CRON_INTERVAL_MINUTES * MINUTE;
const SYNTHETIC_CONSENT = "2026-01-01T00:00:00.000Z";
const SYNTHETIC_MOBILE = "+16045550199";

const goes = (window: SendWindow | null = null, moved: "later" | "earlier" | null = null): Channel => ({ kind: "goes", window, moved });
const notSent = (reason: NotSentReason): Channel => ({ kind: "not_sent", reason });

function fromNow(window: SendWindow, nowMs: number): SendWindow | null {
  const firstMs = Math.max(window.firstMs, Math.ceil(nowMs / TICK) * TICK);
  return firstMs > window.lastMs ? null : { firstMs, lastMs: window.lastMs };
}

function emailReminderWindow(kind: ReminderKind, startsAtMs: number): SendWindow {
  const w = REMINDER_WINDOW_MINUTES[kind];
  return {
    firstMs: Math.ceil((startsAtMs - w.end * MINUTE) / TICK) * TICK,
    lastMs: Math.floor((startsAtMs - w.start * MINUTE) / TICK) * TICK,
  };
}

function textWindow(plan: ReminderPlan): SendWindow {
  return {
    firstMs: Math.ceil(plan.dueFromMs / TICK) * TICK,
    lastMs: Math.floor((plan.dueUntilMs - 1) / TICK) * TICK,
  };
}

function syntheticClient(input: JourneyInput) {
  return {
    phone: SYNTHETIC_MOBILE,
    sms_consent_at: input.agreedToTexts ? SYNTHETIC_CONSENT : null,
    sms_opted_out_at: null,
    sms_opt_out_source: null,
    archived_at: null,
  };
}

const textGate = (input: JourneyInput, smsType: SmsType) =>
  passesConsentGate({ studio: input.studio, client: { ...syntheticClient(input), sms_opt_out_source: null }, smsType });

function appointmentText(input: JourneyInput, smsType: SmsType): Channel {
  const gate = textGate(input, smsType);
  if (!gate.ok) return notSent(gate.reason === "studio_toggle_off" ? "switch_off" : "no_consent");
  return input.textsHeld ? notSent("texts_held") : goes();
}

function waitlistText(input: JourneyInput): Channel {
  if (input.studio.send_waitlist_invitation_sms !== true) return notSent("switch_off");
  if (!prospectMayReceiveSms(syntheticClient(input))) return notSent("no_consent");
  return input.textsHeld ? notSent("texts_held") : goes();
}

function reminderText(input: JourneyInput, kind: ReminderKind): Channel {
  const allowed = appointmentText(input, kind === "24h" ? "reminder_24h" : "reminder_2h");
  if (allowed.kind !== "goes") return allowed;
  if (!clientMayReceiveSmsReminder(syntheticClient(input))) return notSent("no_consent");
  const plan = planReminderSend(kind, input.startsAtMs, input.studio.timezone);
  if (!plan) return notSent("time_zone");
  if (plan.reason === "skipped_previous_evening") return notSent("quiet_hours");
  const allowedRuns = textWindow(plan);
  if (allowedRuns.firstMs > allowedRuns.lastMs) return notSent("quiet_hours");
  const window = fromNow(allowedRuns, input.nowMs);
  if (!window) return notSent("too_late");
  return goes(window, plan.reason === "moved_later" ? "later" : plan.reason === "moved_earlier" ? "earlier" : null);
}

type Intake = { linkInConfirmation: boolean; openAtReminder: boolean; finished: boolean; formFirst: boolean };

function intakeAfterBooking(input: JourneyInput, confirmationEmail: Channel): Intake {
  const policy = parseBookingIntakePolicy(input.studio.booking_intake_policy);
  const stepsFirst = input.studio.booking_steps_v6_enabled === true && (input.path === "online_new" || input.path === "portal_return");
  if (stepsFirst && policy === "before_confirmation") return { linkInConfirmation: false, openAtReminder: false, finished: true, formFirst: true };
  if (stepsFirst && input.path === "online_new") {
    const later = policy === "after_booking";
    return { linkInConfirmation: later, openAtReminder: later, finished: false, formFirst: false };
  }
  if (input.path === "online_new" || input.path === "waitlist_invited") return { linkInConfirmation: true, openAtReminder: true, finished: false, formFirst: false };
  if (input.intake === "finished") return { linkInConfirmation: false, openAtReminder: false, finished: true, formFirst: false };
  const textPasses = textGate(input, "confirmation").ok;
  const linked = input.path === "portal_return" ? policy !== "not_requested" : confirmationEmail.kind === "goes" || textPasses;
  return { linkInConfirmation: linked, openAtReminder: linked || input.intake === "unfinished", finished: false, formFirst: false };
}

function confirmationEmail(input: JourneyInput, text: Channel): Channel {
  if (!input.studio.send_confirmation_emails) return notSent("switch_off");
  return channelMode(input.studio, "confirmation") === "sms_email_fallback" && text.kind === "goes" ? { kind: "backup" } : goes();
}

// Constraint: in this mode the job holds the email until the text is refused or its last run has passed.
function backupReminderEmail(input: JourneyInput, kind: ReminderKind, text: Channel): Channel {
  if (text.kind === "goes") return { kind: "backup" };
  const plan = planReminderSend(kind, input.startsAtMs, input.studio.timezone);
  if (!plan) return notSent("time_zone");
  const handOverMs = Math.ceil(Math.max(plan.dueUntilMs, plan.nominalMs) / TICK) * TICK;
  const last = handOverMs < input.startsAtMs ? { firstMs: handOverMs, lastMs: handOverMs } : null;
  const refused = input.textsHeld ? fromNow(textWindow(plan), input.nowMs) : null;
  if (refused) return goes({ firstMs: refused.firstMs, lastMs: last?.lastMs ?? refused.lastMs });
  return last && last.firstMs >= input.nowMs ? goes(last) : notSent("too_late");
}

function step(id: StepId, email: Channel, text: Channel, extra: Partial<JourneyStep> = {}): JourneyStep {
  return { id, email, text, emailIsIntakeOnly: false, carriesIntake: false, carriesPreCare: false, formDoneFirst: false, textTries: 1, clientCanTurnOff: false, ...extra };
}

function reminder(input: JourneyInput, kind: ReminderKind, intakeOpen: boolean): JourneyStep {
  const { studio } = input;
  const wanted = (kind === "24h" ? studio.send_24h_reminders : studio.send_2h_reminders) === true;
  const carriesIntake = intakeOpen && studio.send_intake_reminders !== false;
  const window = fromNow(emailReminderWindow(kind, input.startsAtMs), input.nowMs);
  const text = reminderText(input, kind);
  const waitsForText = reminderFallbackOn(studio, kind) && !(text.kind === "not_sent" && text.reason === "no_consent");
  const email = !wanted && !carriesIntake
    ? notSent("switch_off")
    : waitsForText ? backupReminderEmail(input, kind, text)
    : window ? goes(window) : notSent("too_late");
  return step(kind === "24h" ? "reminder_24h" : "reminder_2h", email, text, {
    emailIsIntakeOnly: !wanted && email.kind === "goes",
    carriesIntake,
    carriesPreCare: wanted && input.service.hasPreCare,
    textTries: MAX_ATTEMPTS,
    clientCanTurnOff: true,
  });
}

function aftercareEmail(input: JourneyInput): Channel {
  const auto = shouldAutoSendPostcare({
    deliveryMode: input.studio.postcare_delivery_mode,
    status: "completed",
    serviceModality: input.service.modality,
    clientEmail: "client@example.invalid",
    aftercareText: input.studio.postcare_aftercare_text,
  });
  if (auto.ok) return goes();
  if (!input.studio.postcare_aftercare_text?.trim()) return notSent("no_aftercare_text");
  return { kind: "press", reason: input.service.modality === "consultation" ? "consultation" : null };
}

export function closedPath(input: Pick<JourneyInput, "studio" | "admission" | "invitedMayBook" | "path" | "service">): ClosedPath | null {
  if (input.path === "studio_booked") return null;
  if (studioManagesAppointments(input.studio)) return "studio_managed";
  if (input.path === "portal_return") return clientSelfServicePolicyFromStudio(input.studio).portal ? null : "portal_off";
  if (!isBookableByNewClient({ ...input.service, active: true })) return "consultation_first";
  if (input.path === "waitlist_invited") return input.invitedMayBook ? null : input.admission === "unknown" ? "admission_unknown" : "new_clients_closed";
  if (input.admission === "open") return null;
  return input.admission === "waitlist" ? "new_clients_waitlist" : input.admission === "closed" ? "new_clients_closed" : "admission_unknown";
}

export function buildJourney(input: JourneyInput): Journey {
  const closed = closedPath(input);
  if (closed) return { open: false, reason: closed };
  if (input.startsAtMs <= input.nowMs) return { open: false, reason: "time_passed" };

  const { studio, service } = input;
  const selfService = clientSelfServicePolicyFromStudio(studio);
  const confirmationText = appointmentText(input, "confirmation");
  const emailed = confirmationEmail(input, confirmationText);
  const intake = intakeAfterBooking(input, emailed);

  const before: JourneyStep[] = [];
  if (input.path === "waitlist_invited") {
    const joins = input.admission === "waitlist";
    before.push(
      joins
        ? step("waitlist_join", goes(), waitlistText(input), { textTries: 2 })
        : step("waitlist_join", notSent("waitlist_not_open"), notSent("waitlist_not_open")),
      step("waitlist_invitation", goes(), waitlistText(input), { textTries: 2 }),
    );
  }
  before.push(
    step("confirmation", emailed, confirmationText, { carriesIntake: intake.linkInConfirmation, carriesPreCare: service.hasPreCare, formDoneFirst: intake.formFirst }),
    reminder(input, "24h", intake.openAtReminder),
    reminder(input, "2h", intake.openAtReminder),
  );

  const never = notSent("never_by_text");
  const nobody = notSent("nobody_told");
  const press: Channel = { kind: "press", reason: null };
  return {
    open: true,
    before,
    after: [step("aftercare", aftercareEmail(input), never), step("card_receipt", goes(), never), step("card_declined", studio.send_card_declined_email === true ? goes() : notSent("not_offered"), never)],
    changes: [
      step("studio_moves", goes(), never),
      selfService.reschedule
        ? step("client_moves", emailed, confirmationText, { carriesIntake: !intake.finished, carriesPreCare: service.hasPreCare })
        : step("client_moves", notSent("client_cannot_move"), notSent("client_cannot_move")),
      step("studio_cancels", goes(), never),
      selfService.cancellation
        ? step("client_cancels", nobody, nobody)
        : step("client_cancels", notSent("client_cannot_cancel"), notSent("client_cannot_cancel")),
      step("no_show", nobody, nobody),
    ],
    onRequest: [
      step("intake_request", press, never),
      ...(input.canAsk.toSign ? [step("consent_request", press, never)] : []),
      ...(input.canAsk.recordedReceipt ? [step("recorded_receipt", press, never)] : []),
    ],
  };
}
