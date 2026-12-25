import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseTextChoice, suggestedTexts, type TextChoice } from "./text-kinds";

export type OpenTextChoice = { choice: TextChoice; saved: boolean };

export async function readOpenTextChoice(admin: SupabaseClient, studioId: string): Promise<OpenTextChoice | null> {
  const { data, error } = await admin.rpc("studio_text_choice", { p_studio: studioId });
  const read = data as { open?: unknown; chosen?: unknown } | null;
  if (error || read?.open !== true) return null;
  const chosen = parseTextChoice(read.chosen);
  return { choice: chosen ?? suggestedTexts(), saved: chosen !== null };
}

export async function saveTextChoice(admin: SupabaseClient, studioId: string, choice: TextChoice): Promise<"saved" | "not_open" | "failed"> {
  const { data, error } = await admin.rpc("choose_studio_texts", {
    p_studio: studioId,
    p_confirmations: choice.send_confirmation_sms,
    p_reminder_24h: choice.send_24h_sms_reminders,
    p_reminder_2h: choice.send_2h_sms_reminders,
  });
  return error || (data !== "saved" && data !== "not_open") ? "failed" : data;
}
