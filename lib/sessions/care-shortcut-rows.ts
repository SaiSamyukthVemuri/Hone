import type { SupabaseClient } from "@supabase/supabase-js";

export type CareShortcutSettingsRow = { id: string; label: string; archived: boolean; updatedAt: string };

export const ARCHIVED_SHOWN = 200;

// Constraint: active shortcuts are read on their own, so archive history can never hide one.
export async function loadCareShortcutRows(
  supabase: SupabaseClient,
  studioId: string,
): Promise<{ rows: CareShortcutSettingsRow[]; archivedTruncated: boolean } | null> {
  const [active, archived] = await Promise.all([
    supabase
      .from("studio_care_shortcuts")
      .select("id, label, archived_at, updated_at, sort_order")
      .eq("studio_id", studioId)
      .is("archived_at", null)
      .order("sort_order", { ascending: true }),
    supabase
      .from("studio_care_shortcuts")
      .select("id, label, archived_at, updated_at, sort_order")
      .eq("studio_id", studioId)
      .not("archived_at", "is", null)
      .order("archived_at", { ascending: false })
      .limit(ARCHIVED_SHOWN),
  ]);
  if (active.error || archived.error || !Array.isArray(active.data) || !Array.isArray(archived.data)) return null;
  const toRow = (r: Record<string, unknown>): CareShortcutSettingsRow => ({
    id: r.id as string,
    label: r.label as string,
    archived: r.archived_at !== null,
    updatedAt: r.updated_at as string,
  });
  return { rows: [...active.data.map(toRow), ...archived.data.map(toRow)], archivedTruncated: archived.data.length >= ARCHIVED_SHOWN };
}
