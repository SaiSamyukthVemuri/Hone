import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Choices } from "./reminder-preferences";
import { TEXT_CLIENT_COLUMNS, textReminderNotice, type TextClient } from "./text-reminder-eligibility";

export async function getReminderOptions(admin: SupabaseClient, studioId: string, clientId: string) {
  const [studio, client] = await Promise.all([
    admin.from("studios")
      .select("send_24h_reminders,send_2h_reminders,send_24h_sms_reminders,send_2h_sms_reminders")
      .eq("id", studioId).maybeSingle(),
    admin.from("clients").select(TEXT_CLIENT_COLUMNS)
      .eq("studio_id", studioId).eq("id", clientId).is("archived_at", null).maybeSingle<TextClient>(),
  ]);
  if (studio.error || !studio.data || client.error || !client.data) return null;
  const s = studio.data;
  const offered: Choices = {
    email_24h: s.send_24h_reminders === true,
    email_2h: s.send_2h_reminders === true,
    sms_24h: s.send_24h_sms_reminders === true,
    sms_2h: s.send_2h_sms_reminders === true,
  };
  const smsNotice = !offered.sms_24h && !offered.sms_2h
    ? "This studio does not currently offer text reminders."
    : await textReminderNotice(admin, client.data);
  return { offered, smsNotice };
}
