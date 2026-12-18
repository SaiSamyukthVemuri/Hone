import type { ClientClinicalNote } from "@/lib/types/database";
import type { NoteDraftFields } from "./types";

export type DraftSavedElsewhere = { state: "maybe" } | { state: "match"; at: string };

const squash = (s: string): string => s.replace(/\r\n?/g, "\n").replace(/\s+/g, " ").trim();
const areaKey = (a: readonly string[] | undefined): string => (a ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean).sort().join("|");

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
