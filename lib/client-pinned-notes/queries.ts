import { createClient } from "@/lib/supabase/server";
import {
  assertDeterministicOrder,
  fetchAllRows,
  EXPORT_PAGE_SIZE,
} from "@/lib/export/paginate";
import type { ClientPinnedNote } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

export async function getPinnedNotesForClient(
  studioId: string,
  clientId: string,
): Promise<ClientPinnedNote[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("client_pinned_notes")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Failed to load pinned notes: ${dbErrorCode(error)}`);
  return (data ?? []) as ClientPinnedNote[];
}

export async function getPinnedNotesByClient(
  studioId: string,
  clientIds: ReadonlyArray<string>,
): Promise<Map<string, ClientPinnedNote[]>> {
  const out = new Map<string, ClientPinnedNote[]>();
  if (clientIds.length === 0) return out;

  assertDeterministicOrder("client_pinned_notes", ["created_at", "id"]);

  const supabase = await createClient();
  const { data, error } = await fetchAllRows<ClientPinnedNote>((from, to) =>
    supabase
      .from("client_pinned_notes")
      .select("*")
      .eq("studio_id", studioId)
      .in("client_id", clientIds as string[])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
  );
  if (error) throw new Error(`Failed to load pinned notes: ${dbErrorCode(error)}`);

  for (const row of data ?? []) {
    const bucket = out.get(row.client_id);
    if (bucket) bucket.push(row);
    else out.set(row.client_id, [row]);
  }
  return out;
}

export const PINNED_NOTES_PAGE_SIZE = EXPORT_PAGE_SIZE;
