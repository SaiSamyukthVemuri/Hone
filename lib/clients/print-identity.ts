import { readLegalNamesForClients } from "@/lib/clients/legal-identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";

export type PrintIdentity = { preferred_name: string | null; legal_name: string | null };
export type PrintIdentities = { ok: boolean; byClient: Map<string, PrintIdentity> };

type Reader = { from: (table: string) => unknown };
type ClientsTable = { select: (columns: string) => { in: (column: string, values: string[]) => PromiseLike<{ data: unknown; error: { code?: string | null; message?: string | null } | null }> } };

export async function readPrintIdentities(
  supabase: Reader,
  clientIds: readonly string[],
): Promise<PrintIdentities> {
  const ids = [...new Set(clientIds.filter((id) => id.length > 0))];
  const byClient = new Map<string, PrintIdentity>();
  if (ids.length === 0) return { ok: true, byClient };
  let ok = true;

  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await readWithPreferredName((withPreferred) =>
      (supabase.from("clients") as ClientsTable).select(`id, ${preferredNameColumn(withPreferred)}name`).in("id", chunk),
    );
    if (error) {
      ok = false;
      continue;
    }
    for (const row of (data ?? []) as Array<{ id: string; preferred_name?: string | null }>) {
      byClient.set(row.id, { preferred_name: row.preferred_name ?? null, legal_name: null });
    }
  }

  const legal = await readLegalNamesForClients(supabase, ids);
  if (!legal.ok) ok = false;
  else {
    for (const [id, name] of legal.value) {
      const existing = byClient.get(id) ?? { preferred_name: null, legal_name: null };
      byClient.set(id, { ...existing, legal_name: name });
    }
  }
  return { ok, byClient };
}
