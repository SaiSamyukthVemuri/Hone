import "server-only";

import { createClient } from "@/lib/supabase/server";
import { readInChunks } from "@/lib/dashboard/in-chunks";

import { careProvidedLabelsBySession, type CareProvidedRow } from "@/lib/sessions/care-provided-line";

export { careProvidedLabelsBySession, careProvidedLine, type CareProvidedRow } from "@/lib/sessions/care-provided-line";

export async function loadCareProvidedLabels(
  studioId: string,
  sessionIds: ReadonlyArray<string>,
): Promise<Map<string, string[]> | null> {
  if (sessionIds.length === 0) return new Map();
  const supabase = await createClient();
  const read = await readInChunks<CareProvidedRow>([...sessionIds], (chunk) =>
    supabase
      .from("session_care_actions")
      .select("session_id, label_snapshot, recorded_at")
      .eq("studio_id", studioId)
      .in("session_id", chunk)
      .is("removed_at", null)
      .order("recorded_at", { ascending: true }),
  );
  return read.ok ? careProvidedLabelsBySession(read.rows) : null;
}
