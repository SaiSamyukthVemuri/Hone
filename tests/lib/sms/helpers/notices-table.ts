export type Notice = { eventType: string; title: string; dedupeKey: string };

// The notices table as the sweep reads it: this studio's keys that match, newest first. `_` and `%` are SQL's wildcards.
export function noticesTable(notices: ReadonlyArray<Notice>, error: { code: string } | null = null) {
  let matches: RegExp = /^/;
  const q = {
    select: () => q,
    eq: () => q,
    like: (_column: string, pattern: string) => {
      matches = new RegExp(`^${pattern.replace(/_/g, ".").replace(/%/g, ".*")}$`);
      return q;
    },
    order: () => q,
    limit: () => q,
    maybeSingle: async () => {
      const key = notices.map((n) => n.dedupeKey).filter((k) => matches.test(k)).at(-1);
      return { data: key && !error ? { dedupe_key: key } : null, error };
    },
  };
  return q;
}
