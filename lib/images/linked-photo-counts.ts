import { createClient } from "@/lib/supabase/server";

export type LinkedPhotoCounts =
  | { ok: true; bySession: ReadonlyMap<string, number> }
  | { ok: false };

type Row = { id?: string; session_id: string | null };

export function countLinkedPhotos(
  rows: ReadonlyArray<Row>,
  sessionIds: ReadonlyArray<string>,
): Map<string, number> {
  const wanted = new Set(sessionIds);
  const out = new Map<string, number>(sessionIds.map((id) => [id, 0]));
  for (const r of rows) {
    if (r.session_id && wanted.has(r.session_id)) {
      out.set(r.session_id, (out.get(r.session_id) ?? 0) + 1);
    }
  }
  return out;
}

export const LINKED_PHOTO_PAGE_SIZE = 1000;
export const LINKED_PHOTO_MAX_PAGES = 50;

export async function loadLinkedPhotoCounts(
  studioId: string,
  clientId: string,
  sessionIds: ReadonlyArray<string>,
): Promise<LinkedPhotoCounts> {
  if (sessionIds.length === 0) return { ok: true, bySession: new Map() };
  const supabase = await createClient();
  const rows: Row[] = [];
  let offset = 0;
  for (let page = 0; page < LINKED_PHOTO_MAX_PAGES; page++) {
    const { data, error } = await supabase
      .from("treatment_images")
      .select("id, session_id")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .in("session_id", [...sessionIds])
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(offset, offset + LINKED_PHOTO_PAGE_SIZE - 1);
    if (error || !data) return { ok: false };
    if (data.length === 0) {
      return { ok: true, bySession: countLinkedPhotos(rows, sessionIds) };
    }
    rows.push(...data);
    offset += data.length;
  }
  return { ok: false };
}

export function linkedPhotoLine(count: number | undefined): string {
  if (count === undefined) return "Linked photos could not be checked.";
  if (count === 0) return "No photos linked to this visit.";
  return `${count} ${count === 1 ? "photo is" : "photos are"} linked to this visit. Photos are not included in this printout.`;
}
