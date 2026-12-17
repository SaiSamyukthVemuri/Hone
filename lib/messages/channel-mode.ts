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
  sms_email_fallback: "Text, or email if the text can't be sent",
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

// Constraint: only a refusal before the provider was asked may trigger the fallback email; "not_claimed" means another sender holds it.
export function smsRefusedBeforeHandoff(result: SmsSendResult | { ok: false; skipped: true; reason: string } | undefined | null): boolean {
  return Boolean(result && result.ok === false && result.skipped === true && result.reason !== "not_claimed");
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

export function reminderFallbackOn(studio: ModeRow | null | undefined, kind: ReminderKind): boolean {
  return Boolean(studio && channelMode(studio, kind === "24h" ? "reminder_24h" : "reminder_2h") === "sms_email_fallback");
}

export function reminderEmailHeldForText(
  studio: ModeRow | null | undefined,
  appt: Partial<Record<(typeof FALLBACK_DUE_COLUMN)[ReminderKind], string | null>> & { client: SmsClientFields | null },
  kind: ReminderKind,
): boolean {
  if (!reminderFallbackOn(studio, kind) || appt[FALLBACK_DUE_COLUMN[kind]]) return false;
  const client = appt.client;
  return Boolean(client && clientMayReceiveSmsReminder(client) && phonePassesSmsReadPattern(client.phone));
}

export const REMINDER_TEXT_REFUSALS: ReadonlySet<string> = new Set([
  "studio_toggle_off",
  "client_opted_out",
  "client_no_consent",
  "invalid_phone",
  "non_production_deployment",
  "phone_opted_out",
  "suppression_check_failed",
]);
