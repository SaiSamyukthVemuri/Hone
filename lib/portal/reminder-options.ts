import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { availabilityNote, readClientAvailability } from "@/lib/sms/client-sms-availability";
import type { Choices, SmsReminder } from "./reminder-preferences";
import type { PortalSession } from "./session";
import { readPortalSmsRenewal, RENEWAL_CLIENT_COLUMNS, type RenewalClient } from "./sms-renewal";
import { restrictedReminderConsent, TEXT_CLIENT_COLUMNS, TEXT_NOTICES, textReminderNotice, type TextClient } from "./text-reminder-eligibility";

export async function getReminderOptions(admin: SupabaseClient, studioId: string, clientId: string, session?: PortalSession) {
  if (session && (studioId !== session.studioId || clientId !== session.clientId)) return null;
  const [studio, client, rebooking, availability] = await Promise.all([
    admin.from("studios")
      .select("send_24h_reminders,send_2h_reminders,send_24h_sms_reminders,send_2h_sms_reminders")
      .eq("id", studioId).maybeSingle(),
    admin.from("clients").select(session ? RENEWAL_CLIENT_COLUMNS : TEXT_CLIENT_COLUMNS)
      .eq("studio_id", studioId).eq("id", clientId).is("archived_at", null).maybeSingle<TextClient | RenewalClient>(),
    studioSendsRebookingReminders(admin, studioId),
    readClientAvailability(admin, studioId),
  ]);
  if (studio.error || !studio.data || client.error || !client.data) return null;
  const s = studio.data;
  const offered: Choices = {
    email_24h: s.send_24h_reminders === true,
    email_2h: s.send_2h_reminders === true,
    sms_24h: s.send_24h_sms_reminders === true &&
      (availability === "ordinary" || (typeof availability === "object" && availability.reminder_24h)),
    sms_2h: s.send_2h_sms_reminders === true &&
      (availability === "ordinary" || (typeof availability === "object" && availability.reminder_2h)),
    email_rebooking: rebooking,
  };
  const signedIntervals: SmsReminder[] = [];
  const none = "This studio does not currently offer text reminders.";
  let smsNotice: string;
  if (availability === "ordinary") {
    smsNotice = offered.sms_24h || offered.sms_2h
      ? await textReminderNotice(admin, client.data, { studioId, clientId }) : none;
  } else {
    const active = offered.sms_24h || offered.sms_2h;
    const bound = await restrictedReminderConsent(admin, client.data, { studioId, clientId });
    for (const key of ["sms_24h", "sms_2h"] as const) {
      if (bound[key]) signedIntervals.push(key);
      else offered[key] = false;
    }
    smsNotice = bound.notice;
    if (!smsNotice && !active) smsNotice = none;
    if (!smsNotice && !offered.sms_24h && !offered.sms_2h) smsNotice = TEXT_NOTICES.unverified;
  }
  // Constraint: Renewal checks active STOPs under the client lock even when reminder switches are unavailable.
  const renewal = availability !== "closed" && session && "email" in client.data && smsNotice !== TEXT_NOTICES.unknown
    ? await readPortalSmsRenewal(admin, session, client.data, availability).then((current) => current?.offer ?? null).catch(() => null)
    : null;
  return {
    offered,
    renewal,
    restricted: availability !== "ordinary",
    signedIntervals,
    availabilityNote: renewal ? null : availabilityNote(availability),
    smsNotice: renewal && smsNotice === TEXT_NOTICES.unverified
      ? "Reload after renewing to review your text reminders."
      : smsNotice,
  };
}

async function studioSendsRebookingReminders(admin: SupabaseClient, studioId: string): Promise<boolean> {
  const { data, error } = await admin.from("studios").select("send_rebooking_reminders").eq("id", studioId).maybeSingle();
  return !error && (data as { send_rebooking_reminders?: unknown } | null)?.send_rebooking_reminders === true;
}
