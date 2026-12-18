import { matchesClientSearch, sortByMatchRank, type SearchableClient } from "@/lib/clients/name-search";

export function rankDrawerClients<T extends SearchableClient & { id?: string }>(
  clients: readonly T[],
  rawQuery: string,
  max: number,
): { matches: T[]; total: number } {
  const query = rawQuery.trim();
  const seen = new Set<string>();
  const unique = clients.filter((c) => {
    if (c.id === undefined) return true;
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
  const found = unique.filter((c) => matchesClientSearch(c, query));
  const ordered = query.length === 0 ? found : sortByMatchRank(found, query);
  return { matches: ordered.slice(0, max), total: found.length };
}
