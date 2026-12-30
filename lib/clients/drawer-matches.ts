import {
  matchesClientSearch,
  prepareClientQuery,
  sortByMatchRank,
  type ClientNameCache,
  type SearchableClient,
} from "@/lib/clients/name-search";

type DrawerClient = SearchableClient & { id?: string };
type DrawerRoster<T> = { readonly clients: readonly T[]; names: ClientNameCache };

function uniqueClients<T extends DrawerClient>(clients: readonly T[]) {
  const seen = new Set<string>();
  return clients.filter((c) => {
    if (c.id === undefined) return true;
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
}

export function createDrawerRoster<T extends DrawerClient>(clients: readonly T[]): DrawerRoster<T> {
  let unique: T[] | undefined;
  return {
    get clients() {
      return unique ??= uniqueClients(clients);
    },
    names: new Map(),
  };
}

export function rankDrawerClients<T extends DrawerClient>(
  roster: DrawerRoster<T>,
  rawQuery: string,
  max: number,
): { matches: T[]; total: number } {
  const query = rawQuery.trim();
  const clients = roster.clients;
  if (!query) return { matches: clients.slice(0, max), total: clients.length };
  const prepared = prepareClientQuery(query);
  const found = clients.filter((c) => matchesClientSearch(c, prepared, roster.names));
  const ordered = sortByMatchRank(found, query);
  return { matches: ordered.slice(0, max), total: found.length };
}
