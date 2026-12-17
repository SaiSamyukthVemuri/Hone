import { createClient } from "@/lib/supabase/server";
import { noteDraftsEnabledFor } from "./enabled";
import { sanitizeDraftFields } from "./sanitize";
import { NOTE_DRAFT_KINDS, type NoteDraftKind, type NoteDraftLoad, type StoredNoteDraft } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadNoteDrafts(clientId: string, studioId: string): Promise<NoteDraftLoad> {
  if (!UUID.test(clientId) || !noteDraftsEnabledFor(studioId)) return { status: "ok", drafts: [] };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("client_note_drafts")
      .select("kind, target, fields, revision, updated_at, generation")
      .eq("client_id", clientId);
    if (error || !data) return { status: "unavailable" };
    const out: StoredNoteDraft[] = [];
    for (const r of data as Array<{ kind: NoteDraftKind; target: string; fields: unknown; revision: number; updated_at: string; generation: string | null }>) {
      if (!(NOTE_DRAFT_KINDS as readonly string[]).includes(r.kind)) continue;
      if (r.fields == null || !r.generation) continue;
      const fields = sanitizeDraftFields(r.kind, r.fields);
      if (!fields) continue;
      out.push({ key: { clientId, kind: r.kind, target: r.target }, fields, revision: r.revision, savedAt: r.updated_at, generation: r.generation });
    }
    return { status: "ok", drafts: out };
  } catch {
    return { status: "unavailable" };
  }
}
