import type { ClientClinicalNote } from "@/lib/types/database";
import type { NoteDraftFields } from "./types";

// HON-130 (Insurance P3a): a Save that names no draft (the session chart, a failed draft read) leaves the author's draft in place, so it can hold text that is
// already in the note just saved. Reopening the editor restores it, and saving that restore would record the same text twice. This only SAYS so; it never
// hides or discards the draft. Page-side, from the notes the page already loaded: no read, no write.
export type DraftSavedElsewhere = { state: "maybe" } | { state: "match"; at: string };

const squash = (s: string): string => s.replace(/\r\n?/g, "\n").replace(/\s+/g, " ").trim();
const areaKey = (a: readonly string[] | undefined): string => (a ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean).sort().join("|");

/**
 * `notes` are the notes of the draft's own kind. A note counts only if it was saved AFTER the draft's last edit (`savedAt`). With none, null (no warning).
 * "match" when one of them has the same body (whitespace-normalised) and, for a kind that records areas, the same areas; otherwise "maybe".
 */
export function draftSavedElsewhere(
  draft: { fields: NoteDraftFields; savedAt: string },
  notes: readonly Pick<ClientClinicalNote, "body" | "areas" | "created_at">[],
  areasApply: boolean,
): DraftSavedElsewhere | null {
  const since = Date.parse(draft.savedAt);
  if (Number.isNaN(since)) return null;
  const newer = notes.filter((n) => Date.parse(n.created_at) > since);
  if (newer.length === 0) return null;
  const body = squash(draft.fields.body ?? "");
  const hit = body === "" ? undefined : newer
    .filter((n) => squash(n.body) === body && (!areasApply || areaKey(n.areas) === areaKey(draft.fields.areas)))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  return hit ? { state: "match", at: hit.created_at } : { state: "maybe" };
}
