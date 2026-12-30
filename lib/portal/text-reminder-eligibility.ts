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

export async function textReminderNotice(
  admin: SupabaseClient,
  client: TextClient,
  scope: { studioId: string; clientId: string },
): Promise<string> {
  const phone = normalizePhoneForSms(client.phone);
  if (!phone || !isTextablePhone(phone) || !clientMayReceiveSmsReminder(client)) return TEXT_NOTICES.unverified;
  const answer = await lookupPhoneWideSuppression(admin, phone, { recordedOnly: true }).catch(() => null);
  if (!answer?.ok) return TEXT_NOTICES.unknown;
  if (answer.suppressed) return TEXT_NOTICES.stopped;
  const bound = await checkCurrentConsent(admin, { ...scope, phone }, "appointment_reminders");
  if (bound.ok) return "";
  return bound.reason === "permission_read_failed" ? TEXT_NOTICES.unknown : TEXT_NOTICES.unverified;
}
