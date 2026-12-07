"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { Client } from "@/lib/types/database";
import { matchesClientSearch } from "@/lib/clients/name-search";

export type ClientSearchRow = Pick<Client, "id" | "name" | "pronouns" | "phone" | "email">;

type Props = {
  clients: ClientSearchRow[];
  excludeIds?: ReadonlyArray<string>;
  searchOnly?: boolean;
  minChars?: number;
  placeholder?: string;
  emptyLabel?: string;
  promptLabel?: string;
};

export function ClientSearch({
  clients,
  excludeIds,
  searchOnly = false,
  minChars = 2,
  placeholder = "Find client",
  emptyLabel = "No clients match.",
  promptLabel = "Type to search clients.",
}: Props) {
  const [query, setQuery] = useState("");

  const excludeSet = useMemo(() => {
    const set = new Set<string>();
    for (const id of excludeIds ?? []) {
      if (typeof id === "string" && id.length > 0) set.add(id);
    }
    return set;
  }, [excludeIds]);

  const trimmedQuery = query.trim();
  const queryLower = trimmedQuery.toLowerCase();
  const minimumMet = queryLower.length >= minChars;

  function nameMatches(c: ClientSearchRow): boolean {
    return matchesClientSearch(c, trimmedQuery);
  }

  const { visible, suppressedByExclude } = useMemo(() => {
    if (searchOnly && !minimumMet) {
      return { visible: [] as ClientSearchRow[], suppressedByExclude: 0 };
    }

    if (!minimumMet) {
      return {
        visible: clients.filter((c) => !excludeSet.has(c.id)),
        suppressedByExclude: 0,
      };
    }

    const matches = clients.filter(nameMatches);
    const inExclude = matches.filter((c) => excludeSet.has(c.id)).length;
    const shown = matches.filter((c) => !excludeSet.has(c.id));
    return { visible: shown, suppressedByExclude: inExclude };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, excludeSet, trimmedQuery, minimumMet, searchOnly]);

  const showPrompt = searchOnly && !minimumMet;
  const showEmpty = !showPrompt && visible.length === 0;

  return (
    <div className="flex flex-col gap-3">
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded-lg border border-neutral-300 bg-white px-4 py-3 text-base outline-none placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
        autoComplete="off"
        autoCapitalize="none"
      />
      {showPrompt && (
        <p className="py-6 text-center text-sm text-neutral-500">
          {promptLabel}
        </p>
      )}
      {showEmpty && (
        <p className="py-6 text-center text-sm text-neutral-500">
          {emptyLabel}
          {suppressedByExclude > 0 && (
            <>
              {" "}
              {suppressedByExclude}{" "}
              {suppressedByExclude === 1 ? "match is" : "matches are"} already
              on today&rsquo;s roster.
            </>
          )}
        </p>
      )}
      {!showPrompt && visible.length > 0 && (
        <ul className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {visible.map((c) => (
            <ClientResultRow key={c.id} client={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

// Renders one client row. Contact info is read strictly from the client's own
// columns; never from any other record (studio, practitioner, etc.).
function ClientResultRow({ client }: { client: ClientSearchRow }) {
  const bits: string[] = [];
  if (client.pronouns) bits.push(client.pronouns);
  if (client.phone) bits.push(client.phone);
  if (client.email) bits.push(client.email);

  return (
    <li>
      <Link
        href={`/clients/${client.id}`}
        className="flex items-center justify-between gap-3 px-4 py-4 hover:bg-neutral-50 dark:hover:bg-neutral-900"
      >
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{client.name}</div>
          {bits.length > 0 && (
            <div className="truncate text-xs text-neutral-500">
              {bits.join(" · ")}
            </div>
          )}
        </div>
        <span className="text-sm text-neutral-400">›</span>
      </Link>
    </li>
  );
}
