import "server-only";

import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

export async function loadClientNames(studioId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids)];
  const out = new Map<string, string>();
  const supabase = await createClient();
  for (let i = 0; i < wanted.length; i += 100) {
    const { data, error } = await readWithPreferredName((p) => supabase.from("clients").select(`id, ${preferredNameColumn(p)}name`).eq("studio_id", studioId).in("id", wanted.slice(i, i + 100)));
    if (error) throw new Error(`Failed to load client names: ${dbErrorCode(error)}`);
    for (const c of (data ?? []) as unknown as { id: string; name: string; preferred_name?: string | null }[]) out.set(c.id, clientDisplayName(c));
  }
  return out;
}
