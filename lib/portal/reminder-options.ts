import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientMayReceiveSmsReminder } from "@/lib/cron/sms-reminder-eligibility";
import { isTextablePhone, normalizePhoneForSms } from "@/lib/sms/phone";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import type { Choices } from "./reminder-preferences";

export async function getReminderOptions(admin: SupabaseClient, studioId: string, clientId: string) {
  const [studio, client] = await Promise.all([
    admin.from("studios")
      .select("send_24h_reminders,send_2h_reminders,send_24h_sms_reminders,send_2h_sms_reminders")
      .eq("id", studioId).maybeSingle(),
    admin.from("clients").select("phone,sms_consent_at,sms_opted_out_at,archived_at")
      .eq("studio_id", studioId).eq("id", clientId).is("archived_at", null).maybeSingle(),
  ]);
  if (studio.error || !studio.data || client.error || !client.data) return null;
  const s = studio.data;
  const offered: Choices = {
    email_24h: s.send_24h_reminders === true,
    email_2h: s.send_2h_reminders === true,
    sms_24h: s.send_24h_sms_reminders === true,
    sms_2h: s.send_2h_sms_reminders === true,
  };
  let smsNotice = "";
  const phone = normalizePhoneForSms(client.data.phone);
  if (!offered.sms_24h && !offered.sms_2h) {
    smsNotice = "This studio does not currently offer text reminders.";
  } else if (!phone || !isTextablePhone(phone) || !clientMayReceiveSmsReminder(client.data)) {
    smsNotice = "Text reminders are off. Contact your studio to verify your mobile number and text consent.";
  } else {
    const answer = await lookupPhoneWideSuppression(admin, phone).catch(() => null);
    if (!answer?.ok) smsNotice = "We couldn’t verify your text preferences. Please try again later.";
    else if (answer.suppressed) smsNotice = "Texts are blocked for your number. Changing a reminder cannot undo STOP.";
  }
  return { offered, smsNotice };
}
