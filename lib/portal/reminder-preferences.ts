import type { SupabaseClient } from "@supabase/supabase-js";

export const reminders = ["email_24h", "email_2h", "sms_24h", "sms_2h"] as const;
export type Reminder = typeof reminders[number];
export type Choices = Record<Reminder, boolean>;

export function isReminder(value: unknown): value is Reminder {
  return reminders.some((key) => key === value);
}

// Constraint: Only a successful read without an override preserves existing delivery eligibility.
export async function loadReminderChoices(
  admin: SupabaseClient, studioId: string, clientId: string,
): Promise<Choices | null> {
  if (!studioId || !clientId) return null;
  try {
    const { data, error } = await admin.from("client_reminder_preferences")
      .select("reminder,enabled").eq("studio_id", studioId).eq("client_id", clientId);
    if (error || !Array.isArray(data)) return null;
    const choices = { email_24h: true, email_2h: true, sms_24h: true, sms_2h: true };
    for (const row of data) {
      const key: unknown = row?.reminder;
      if (!isReminder(key) || typeof row.enabled !== "boolean") return null;
      choices[key] = row.enabled;
    }
    return choices;
  } catch {
    return null;
  }
}
