import "server-only";
import { createClient } from "@/lib/supabase/server";
import type {
  ClientClinicalNote,
  ClinicalNoteKind,
  ClinicalNoteWithAuthor,
} from "@/lib/types/database";

export const CLINICAL_NOTE_KINDS: ReadonlyArray<ClinicalNoteKind> = [
  "consultation",
  "skin_hair_analysis",
];

export const CLINICAL_NOTE_KIND_LABEL: Record<ClinicalNoteKind, string> = {
  consultation: "Consultation notes",
  skin_hair_analysis: "Skin & hair analysis",
};

const SELECT_COLS =
  "id, client_id, studio_id, practitioner_id, kind, body, areas, occurred_at, supersedes_note_id, created_at";

async function attachAuthors(
  rows: ClientClinicalNote[],
): Promise<Map<string, string | null>> {
  const ids = [...new Set(rows.map((r) => r.practitioner_id))];
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  const { data } = await supabase
    .from("practitioners")
    .select("id, display_name")
    .in("id", ids);
  const map = new Map<string, string | null>();
  for (const p of (data ?? []) as Array<{ id: string; display_name: string | null }>) {
    map.set(p.id, p.display_name);
  }
  return map;
}

export async function getLatestClinicalNote(
  clientId: string,
  kind: ClinicalNoteKind,
): Promise<{ latest: ClinicalNoteWithAuthor | null; total: number }> {
  const supabase = await createClient();
  const { data, count } = await supabase
    .from("client_clinical_notes")
    .select(SELECT_COLS, { count: "exact" })
    .eq("client_id", clientId)
    .eq("kind", kind)
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(50);
  const rows = (data ?? []) as ClientClinicalNote[];
  const superseded = new Set(
    rows.map((r) => r.supersedes_note_id).filter((x): x is string => !!x),
  );
  const ordered = [...rows].sort(
    (a, b) =>
      new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime() ||
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  const head = ordered.find((r) => !superseded.has(r.id)) ?? null;
  if (!head) return { latest: null, total: count ?? 0 };
  const authors = await attachAuthors([head]);
  return {
    latest: {
      ...head,
      author_name: authors.get(head.practitioner_id) ?? null,
      is_superseded: superseded.has(head.id),
    },
    total: count ?? 0,
  };
}

export async function getClinicalNotesSummary(clientId: string): Promise<
  Record<ClinicalNoteKind, { latest: ClinicalNoteWithAuthor | null; total: number }>
> {
  const [consultation, skin] = await Promise.all([
    getLatestClinicalNote(clientId, "consultation"),
    getLatestClinicalNote(clientId, "skin_hair_analysis"),
  ]);
  return { consultation, skin_hair_analysis: skin };
}

export async function getClinicalNotesForExport(
  clientId: string,
  kind: ClinicalNoteKind,
): Promise<ClinicalNoteWithAuthor[]> {
  const PAGE = 100;
  const HARD_CAP = 2000;
  const all: ClinicalNoteWithAuthor[] = [];
  for (let offset = 0; offset < HARD_CAP; offset += PAGE) {
    const { notes } = await getClinicalNoteHistory(clientId, kind, {
      limit: PAGE,
      offset,
    });
    all.push(...notes);
    if (notes.length < PAGE) break;
  }
  return all;
}

export async function getClinicalNoteHistory(
  clientId: string,
  kind: ClinicalNoteKind,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ notes: ClinicalNoteWithAuthor[]; total: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const supabase = await createClient();
  const { data, count } = await supabase
    .from("client_clinical_notes")
    .select(SELECT_COLS, { count: "exact" })
    .eq("client_id", clientId)
    .eq("kind", kind)
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);
  const rows = (data ?? []) as ClientClinicalNote[];
  const { data: linkData } = await supabase
    .from("client_clinical_notes")
    .select("supersedes_note_id")
    .eq("client_id", clientId)
    .eq("kind", kind)
    .not("supersedes_note_id", "is", null);
  const superseded = new Set(
    ((linkData ?? []) as Array<{ supersedes_note_id: string | null }>)
      .map((r) => r.supersedes_note_id)
      .filter((x): x is string => !!x),
  );
  const authors = await attachAuthors(rows);
  return {
    notes: rows.map((r) => ({
      ...r,
      author_name: authors.get(r.practitioner_id) ?? null,
      is_superseded: superseded.has(r.id),
    })),
    total: count ?? 0,
  };
}
