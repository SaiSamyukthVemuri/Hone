import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingRelationError } from "@/lib/supabase/missing-relation";

export const reminders = ["email_24h", "email_2h", "sms_24h", "sms_2h", "email_rebooking"] as const;
export type Reminder = typeof reminders[number];
export type SmsReminder = Extract<Reminder, "sms_24h" | "sms_2h">;
export type Choices = Record<Reminder, boolean>;
export type ChoiceState = { kind: "ok"; choices: Choices; savedSms: SmsReminder[] } | { kind: "not_installed" };

const TABLE = "client_reminder_preferences";

export function isReminder(value: unknown): value is Reminder {
  return reminders.some((key) => key === value);
}

function defaultChoices(): Choices {
  return { email_24h: true, email_2h: true, sms_24h: true, sms_2h: true, email_rebooking: true };
}

// Constraint: Only a successful read, or a table 0466 has not created yet, preserves existing delivery eligibility.
export async function loadReminderChoiceState(
  admin: SupabaseClient, studioId: string, clientId: string,
): Promise<ChoiceState | null> {
  if (!studioId || !clientId) return null;
  try {
    const { data, error } = await admin.from(TABLE)
      .select("reminder,enabled").eq("studio_id", studioId).eq("client_id", clientId);
    if (error) return isMissingRelationError(error, TABLE) ? { kind: "not_installed" } : null;
    if (!Array.isArray(data)) return null;
    const choices = defaultChoices();
    const savedSms: SmsReminder[] = [];
    for (const row of data) {
      const key: unknown = row?.reminder;
      if (!isReminder(key) || typeof row.enabled !== "boolean") return null;
      choices[key] = row.enabled;
      if ((key === "sms_24h" || key === "sms_2h") && row.enabled) savedSms.push(key);
    }
    return { kind: "ok", choices, savedSms };
  } catch {
    return null;
  }
}

export async function loadReminderChoices(
  admin: SupabaseClient, studioId: string, clientId: string,
): Promise<Choices | null> {
  const state = await loadReminderChoiceState(admin, studioId, clientId);
  if (!state) return null;
  return state.kind === "ok" ? state.choices : defaultChoices();
}

// Constraint: the rebooking reminder sender calls this before every send; it can only turn a reminder off.
export async function rebookingReminderAllowed(
  admin: SupabaseClient, studioId: string, clientId: string,
): Promise<boolean> {
  const choices = await loadReminderChoices(admin, studioId, clientId);
  return choices?.email_rebooking === true;
}
