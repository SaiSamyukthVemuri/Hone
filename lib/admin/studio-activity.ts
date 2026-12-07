import type { SupabaseClient } from "@supabase/supabase-js";

export const STUDIO_ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000;

export const STUDIO_ACTIVITY_SOURCES = [
  { table: "appointments", column: "updated_at" },
  { table: "sessions", column: "created_at" },
  { table: "session_blocks", column: "updated_at" },
  { table: "appointment_settlements", column: "recorded_at" },
] as const;

export type StudioActivity =
  | { state: "active"; at: string }
  | { state: "inactive"; at: string | null }
  | { state: "unknown"; at: null };

export function classifyStudioActivity(
  latest: string | null,
  failed: number,
  now: number,
  windowMs: number = STUDIO_ACTIVITY_WINDOW_MS,
): StudioActivity {
  const t = latest === null ? NaN : Date.parse(latest);
  if (Number.isFinite(t) && now - t <= windowMs) return { state: "active", at: latest! };
  if (failed > 0) return { state: "unknown", at: null };
  return { state: "inactive", at: Number.isFinite(t) ? latest : null };
}

export async function loadStudioActivity(
  admin: SupabaseClient,
  studioId: string,
  now: number = Date.now(),
): Promise<StudioActivity> {
  const answers = await Promise.all(
    STUDIO_ACTIVITY_SOURCES.map(async ({ table, column }) => {
      try {
        const { data, error } = await admin
          .from(table)
          .select(column)
          .eq("studio_id", studioId)
          .order(column, { ascending: false })
          .limit(1);
        if (error) return { ok: false as const };
        const row = (data as unknown as Array<Record<string, unknown>> | null)?.[0];
        const v = row?.[column];
        return { ok: true as const, at: typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null };
      } catch {
        return { ok: false as const };
      }
    }),
  );
  let latest: string | null = null;
  let failed = 0;
  for (const a of answers) {
    if (!a.ok) failed += 1;
    else if (a.at !== null && (latest === null || Date.parse(a.at) > Date.parse(latest))) latest = a.at;
  }
  return classifyStudioActivity(latest, failed, now);
}
