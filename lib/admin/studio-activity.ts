import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { readStudioFacts } from "./console-reads";

export const STUDIO_ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000;

export type StudioActivity =
  | { state: "active"; at: string }
  | { state: "inactive"; at: string | null }
  | { state: "unknown"; at: null };

export async function loadStudioActivity(admin: ReturnType<typeof createAdminClient>, studioId: string, now: number = Date.now()): Promise<StudioActivity> {
  const facts = (await readStudioFacts(admin, studioId))?.get(studioId);
  if (!facts) return { state: "unknown", at: null };
  const at = facts.lastActivityAt;
  return at && now - Date.parse(at) <= STUDIO_ACTIVITY_WINDOW_MS ? { state: "active", at } : { state: "inactive", at };
}
