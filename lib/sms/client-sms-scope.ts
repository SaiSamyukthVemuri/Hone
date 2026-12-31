import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type ClientSmsScope =
  | "ordinary"
  | "closed"
  | { confirmations: boolean; reminder_24h: boolean; reminder_2h: boolean };

const studioKey = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function readClientSmsScope(admin: SupabaseClient, studioId: string): Promise<ClientSmsScope> {
  if (typeof studioId !== "string" || !studioKey.test(studioId) ||
      studioId === "00000000-0000-0000-0000-000000000000") return "closed";
  try {
    const { data, error } = await admin.rpc("client_sms_scope", { p_studio_id: studioId });
    if (error) return "closed";
    if (data === "ordinary") return "ordinary";
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 3) return "closed";
    const { confirmations, reminder_24h, reminder_2h } = data;
    if (typeof confirmations !== "boolean" || typeof reminder_24h !== "boolean" || typeof reminder_2h !== "boolean" ||
        !(confirmations || reminder_24h || reminder_2h)) return "closed";
    return { confirmations, reminder_24h, reminder_2h };
  } catch {
    return "closed";
  }
}
