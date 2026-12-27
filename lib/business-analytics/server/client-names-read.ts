import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";

import type { NameLookup } from "../named-clients";

export const NAME_CHUNK = 150;
const PARALLEL = 4;

type NameRow = { id: string; name: string | null; preferred_name?: string | null };

export async function readClientNames(supabase: SupabaseClient, studioId: string, clientIds: readonly string[]): Promise<NameLookup> {
  const ids = [...new Set(clientIds)];
  const names = new Map<string, string>();
  if (ids.length === 0) return { ok: true, names };
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += NAME_CHUNK) chunks.push(ids.slice(i, i + NAME_CHUNK));
  const results: NameRow[][] = [];
  let next = 0;
  let failed = false;
  async function readChunks() {
    while (!failed && next < chunks.length) {
      const i = next++;
      const r = await readWithPreferredName((includePreferred) =>
        supabase.from("clients").select(`${preferredNameColumn(includePreferred)}id, name`).eq("studio_id", studioId).is("archived_at", null).in("id", chunks[i]),
      );
      if (r.error || !r.data) {
        failed = true;
        return;
      }
      results[i] = r.data as unknown as NameRow[];
    }
  }
  await Promise.all(Array.from({ length: Math.min(chunks.length, PARALLEL) }, readChunks));
  if (failed) return { ok: false };
  for (const rows of results) {
    for (const row of rows) {
      const shown = clientDisplayName({ name: row.name, preferred_name: row.preferred_name });
      if (shown !== "") names.set(row.id, shown);
    }
  }
  return { ok: true, names };
}
