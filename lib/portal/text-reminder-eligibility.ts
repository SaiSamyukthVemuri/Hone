import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientMayReceiveSmsReminder } from "@/lib/cron/sms-reminder-eligibility";
import { checkCurrentConsent } from "@/lib/sms/current-consent";
import { isTextablePhone, normalizePhoneForSms } from "@/lib/sms/phone";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";

export const TEXT_CLIENT_COLUMNS = "phone,sms_consent_at,sms_opted_out_at,sms_opt_out_source,archived_at";

export type TextClient = {
  phone: string | null;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source: string | null;
  archived_at: string | null;
};

export const TEXT_NOTICES = {
  unverified: "Text reminders are off. Contact your studio to verify your mobile number and text consent.",
  unknown: "We couldn’t verify your text preferences. Please try again later.",
  stopped: "Texts are blocked for your number. Changing a reminder cannot undo STOP.",
} as const;

async function phoneNotice(admin: SupabaseClient, phone: string) {
  const answer = await lookupPhoneWideSuppression(admin, phone, { recordedOnly: true }).catch(() => null);
  if (!answer?.ok) return TEXT_NOTICES.unknown;
  return answer.suppressed ? TEXT_NOTICES.stopped : "";
}

export async function restrictedReminderConsent(
  admin: SupabaseClient, client: TextClient, scope: { studioId: string; clientId: string },
) {
  const phone = normalizePhoneForSms(client.phone);
  if (!phone || !isTextablePhone(phone) || !clientMayReceiveSmsReminder(client)) {
    return { sms_24h: false, sms_2h: false, notice: TEXT_NOTICES.unverified };
  }
  // Security: a disabled interval can still have an agreement to withdraw. Never infer one interval from the other.
  const [notice, day, soon] = await Promise.all([
    phoneNotice(admin, phone),
    checkCurrentConsent(admin, { ...scope, phone }, "appointment_reminders", "reminder_24h"),
    checkCurrentConsent(admin, { ...scope, phone }, "appointment_reminders", "reminder_2h"),
  ]);
  const unreadable = (!day.ok && day.reason === "permission_read_failed") || (!soon.ok && soon.reason === "permission_read_failed");
  return { sms_24h: day.ok, sms_2h: soon.ok, notice: notice || (unreadable ? TEXT_NOTICES.unknown : "") };
}

export async function textReminderNotice(
  admin: SupabaseClient,
  client: TextClient,
  scope: { studioId: string; clientId: string },
): Promise<string> {
  const phone = normalizePhoneForSms(client.phone);
  if (!phone || !isTextablePhone(phone) || !clientMayReceiveSmsReminder(client)) return TEXT_NOTICES.unverified;
  const notice = await phoneNotice(admin, phone);
  if (notice) return notice;
  const bound = await checkCurrentConsent(admin, { ...scope, phone }, "appointment_reminders");
  if (bound.ok) return "";
  return bound.reason === "permission_read_failed" ? TEXT_NOTICES.unknown : TEXT_NOTICES.unverified;
}
