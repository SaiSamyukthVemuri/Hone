import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatSmsSenderNumber } from "./sender-display";
import { resolveStudioSmsSender } from "./studio-sender";

export async function studioStartNumber(admin: SupabaseClient, studioId: string): Promise<string | null> {
  try {
    const sender = await resolveStudioSmsSender(admin, studioId);
    return sender.ok && sender.senderE164 ? formatSmsSenderNumber(sender.senderE164) : null;
  } catch {
    return null;
  }
}
