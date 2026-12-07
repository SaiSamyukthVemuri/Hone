import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type ReminderAuthorityMode = "operation" | "legacy" | "unavailable";

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export async function detectReminderAuthorityMode(admin: SupabaseClient): Promise<ReminderAuthorityMode> {
  try {
    const { data, error } = await admin.rpc("inspect_appointment_email_operation", {
      p_studio_id: NIL_UUID,
      p_appointment_id: NIL_UUID,
      p_purpose: "reminder_24h",
    });
    if (error) {
      return error.code === "PGRST202" || error.code === "42883" ? "legacy" : "unavailable";
    }
    return data !== null && typeof data === "object" && !Array.isArray(data) && typeof (data as { kind?: unknown }).kind === "string"
      ? "operation"
      : "unavailable";
  } catch {
    return "unavailable";
  }
}
