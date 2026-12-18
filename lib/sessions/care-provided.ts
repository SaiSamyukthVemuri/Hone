import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { CareAction, CareShortcut } from "@/lib/sessions/care-selection";

export type CareProvided = { shortcuts: CareShortcut[]; actions: CareAction[] };

export async function getCareProvided(studioId: string, sessionId: string): Promise<CareProvided | "unavailable"> {
  const supabase = await createClient();
  const [shortcuts, actions] = await Promise.all([
    supabase
      .from("studio_care_shortcuts")
      .select("id, label")
      .eq("studio_id", studioId)
      .is("archived_at", null)
      .order("sort_order", { ascending: true })
      .limit(20),
    supabase
      .from("session_care_actions")
      .select("id, shortcut_id, label_snapshot, recorded_at")
      .eq("studio_id", studioId)
      .eq("session_id", sessionId)
      .is("removed_at", null)
      .order("recorded_at", { ascending: true }),
  ]);
  if (shortcuts.error || actions.error) return "unavailable";
  return {
    shortcuts: (shortcuts.data ?? []).map((s) => ({ id: s.id as string, label: s.label as string })),
    actions: (actions.data ?? []).map((a) => ({
      id: a.id as string,
      shortcutId: a.shortcut_id as string,
      label: a.label_snapshot as string,
      recordedAt: a.recorded_at as string,
    })),
  };
}
