import { clientMayReceiveSmsReminder, phonePassesSmsReadPattern, type SmsClientFields } from "@/lib/cron/sms-reminder-eligibility";
import type { SmsSendResult } from "@/lib/sms/send-appointment";

export const CHANNEL_MODES = ["off", "email", "sms", "both", "sms_email_fallback"] as const;
export type ChannelMode = (typeof CHANNEL_MODES)[number];

export const MODE_NOTIFICATIONS = ["confirmation", "reminder_24h", "reminder_2h"] as const;
export type ModeNotification = (typeof MODE_NOTIFICATIONS)[number];

export const MODE_COLUMNS = {
  confirmation: { email: "send_confirmation_emails", sms: "send_confirmation_sms", fallback: "confirmation_email_fallback" },
  reminder_24h: { email: "send_24h_reminders", sms: "send_24h_sms_reminders", fallback: "reminder_24h_email_fallback" },
  reminder_2h: { email: "send_2h_reminders", sms: "send_2h_sms_reminders", fallback: "reminder_2h_email_fallback" },
} as const;

type ModeColumns = (typeof MODE_COLUMNS)[ModeNotification];
export type ModeRow = { [K in ModeColumns["email"] | ModeColumns["sms"] | ModeColumns["fallback"]]?: boolean | null };

export const MODE_LABELS: Record<ChannelMode, string> = {
  off: "Off",
  email: "Email only",
  sms: "Text only",
  both: "Email and text",
  sms_email_fallback: "Text, email if the text can't be sent",
};

export function isChannelMode(value: unknown): value is ChannelMode {
  return typeof value === "string" && (CHANNEL_MODES as ReadonlyArray<string>).includes(value);
}

export function isModeNotification(value: unknown): value is ModeNotification {
  return typeof value === "string" && (MODE_NOTIFICATIONS as ReadonlyArray<string>).includes(value);
}

export function channelMode(row: ModeRow, notification: ModeNotification): ChannelMode {
  const c = MODE_COLUMNS[notification];
  const email = row[c.email] === true;
  const sms = row[c.sms] === true;
  if (email && sms) return row[c.fallback] === true ? "sms_email_fallback" : "both";
  if (email) return "email";
  if (sms) return "sms";
  return "off";
}

export function columnsForMode(notification: ModeNotification, mode: ChannelMode): Record<string, boolean> {
  const c = MODE_COLUMNS[notification];
  const email = mode === "email" || mode === "both" || mode === "sms_email_fallback";
  const sms = mode === "sms" || mode === "both" || mode === "sms_email_fallback";
  return { [c.email]: email, [c.sms]: sms, [c.fallback]: mode === "sms_email_fallback" };
}

export function fallbacksClearedBy(next: Partial<Record<string, boolean>>): Record<string, false> {
  const cleared: Record<string, false> = {};
  for (const n of MODE_NOTIFICATIONS) {
    const c = MODE_COLUMNS[n];
    if (next[c.email] === false || next[c.sms] === false) cleared[c.fallback] = false;
  }
  return cleared;
}

// Constraint: only errors raised before the request to the provider; a provider reply means it was asked.
export const SMS_PRE_PROVIDER_ERRORS: ReadonlySet<string> = new Set([
  "sms_destination_unsupported",
  "sms_fenced_non_production",
  "twilio_not_configured",
  "twilio_missing_sender",
  "sms_render_failed",
  "texting_limit_reached",
  "texting_not_on",
  "texting_limit_not_read",
]);

type SmsOutcome =
  | SmsSendResult
  | { ok: false; skipped: true; reason: string }
  | { ok: false; skipped?: false; error: string; possiblySent?: boolean };

// Constraint: fallback email only for a refusal before the provider; a claim held elsewhere is no refusal.
export function smsRefusedBeforeHandoff(result: SmsOutcome | undefined | null): boolean {
  if (!result || result.ok !== false) return false;
  if (result.skipped === true) return result.reason !== "not_claimed";
  return !("possiblySent" in result && result.possiblySent === true) && SMS_PRE_PROVIDER_ERRORS.has(result.error);
}

export async function deliverConfirmation<E, S extends SmsSendResult | undefined>(args: {
  fallback: boolean;
  sendEmail: () => Promise<E>;
  sendSms: () => Promise<S>;
}): Promise<{ email: E | null; sms: S }> {
  if (!args.fallback) {
    const email = await args.sendEmail();
    return { email, sms: await args.sendSms() };
  }
  const sms = await args.sendSms();
  return { email: smsRefusedBeforeHandoff(sms) ? await args.sendEmail() : null, sms };
}

export type ReminderKind = "24h" | "2h";
export const FALLBACK_DUE_COLUMN = {
  "24h": "sms_reminder_24h_fallback_due_at",
  "2h": "sms_reminder_2h_fallback_due_at",
} as const;
const FALLBACK_STARTS_COLUMN = {
  "24h": "sms_reminder_24h_fallback_starts_at",
  "2h": "sms_reminder_2h_fallback_starts_at",
} as const;

export type FallbackStamp = Partial<
  Record<(typeof FALLBACK_DUE_COLUMN)[ReminderKind] | (typeof FALLBACK_STARTS_COLUMN)[ReminderKind], string | null>
> & { starts_at: string };

// Constraint: a stamp counts only for the start it was made for; a moved appointment is tried by text again.
export function fallbackStampCurrent(appt: FallbackStamp, kind: ReminderKind): boolean {
  const stampedFor = appt[FALLBACK_STARTS_COLUMN[kind]];
  return Boolean(appt[FALLBACK_DUE_COLUMN[kind]] && stampedFor && Date.parse(stampedFor) === Date.parse(appt.starts_at));
}

export function reminderFallbackOn(studio: ModeRow | null | undefined, kind: ReminderKind): boolean {
  return Boolean(studio && channelMode(studio, kind === "24h" ? "reminder_24h" : "reminder_2h") === "sms_email_fallback");
}

const SMS_SENT_COLUMN = {
  "24h": "sms_reminder_24h_sent_at",
  "2h": "sms_reminder_2h_sent_at",
} as const;
const SMS_ATTEMPTS_COLUMN = {
  "24h": "sms_reminder_24h_send_attempts",
  "2h": "sms_reminder_2h_send_attempts",
} as const;

type ReminderSmsHistory = Partial<Record<(typeof SMS_ATTEMPTS_COLUMN)[ReminderKind], number | null>>;

// Constraint: pre-provider refusals stamp at once, so an unstamped claim may have reached the provider.
export function reminderTextAttempted(appt: ReminderSmsHistory, kind: ReminderKind): boolean {
  return (appt[SMS_ATTEMPTS_COLUMN[kind]] ?? 0) > 0;
}

export function reminderEmailHeldForText(
  studio: ModeRow | null | undefined,
  appt: FallbackStamp & Partial<Record<(typeof SMS_SENT_COLUMN)[ReminderKind], string | null>> &
    ReminderSmsHistory & { client: SmsClientFields | null },
  kind: ReminderKind,
  clientWantsText = true,
): boolean {
  if (!reminderFallbackOn(studio, kind) || fallbackStampCurrent(appt, kind)) return false;
  if (appt[SMS_SENT_COLUMN[kind]] || reminderTextAttempted(appt, kind)) return true;
  if (!clientWantsText) return false;
  const client = appt.client;
  return Boolean(client && clientMayReceiveSmsReminder(client) && phonePassesSmsReadPattern(client.phone));
}

// Constraint: the text may still go, or the reminder no longer applies; every other skip is a refusal.
const REMINDER_TEXT_NOT_REFUSED: ReadonlySet<string> = new Set([
  "not_claimed",
  "already_delivered",
  "not_confirmed",
  "outside_window",
  "not_found",
  "invalid_input",
  "reminder_superseded",
  "reminder_claim_unavailable",
  "quiet_hours_deferred",
  "permission_read_failed",
  "sender_read_failed",
]);

export function reminderTextRefused(reason: string): boolean {
  return !REMINDER_TEXT_NOT_REFUSED.has(reason);
}