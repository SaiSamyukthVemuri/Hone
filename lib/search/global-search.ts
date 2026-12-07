export type SearchResultType =
  | "client"
  | "appointment"
  | "memory"
  | "record"
  | "page";

export type SearchResult = {
  id: string;
  type: SearchResultType;
  title: string;
  subtitle?: string;
  href: string;
  date?: string;
  badge?: string;
};

export type SearchGroup = {
  label: string;
  results: SearchResult[];
};

export const SEARCH_MIN_CHARS = 2;

export const CLIENT_SCAN_CAP_PER_READ = 2000;
export const SEARCH_MAX_QUERY_LENGTH = 80;

export const SEARCH_TOTAL_CAP = 12;

export const NAV_RESULT_CAP = 6;

export const SEARCH_RESULT_CAP = SEARCH_TOTAL_CAP + NAV_RESULT_CAP;

export const GROUP_ORDER: ReadonlyArray<{
  type: SearchResultType;
  label: string;
}> = [
  { type: "client", label: "Clients" },
  { type: "appointment", label: "Appointments" },
  { type: "memory", label: "Treatment Memory" },
  { type: "record", label: "Records" },
  { type: "page", label: "Settings & Pages" },
];

export function escapeIlike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

export function containsPattern(query: string): string {
  return `%${escapeIlike(query)}%`;
}

export function orFilterValue(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

export function orIlike(columns: readonly string[], pattern: string): string {
  return columns.map((col) => `${col}.ilike.${orFilterValue(pattern)}`).join(",");
}

export function sanitizeQuery(raw: string): string {
  return raw.trim().slice(0, SEARCH_MAX_QUERY_LENGTH);
}

export function capResults(results: SearchResult[]): SearchResult[] {
  const data: SearchResult[] = [];
  const nav: SearchResult[] = [];
  for (const r of results) {
    if (r.type === "page") {
      if (nav.length < NAV_RESULT_CAP) nav.push(r);
    } else if (data.length < SEARCH_TOTAL_CAP) {
      data.push(r);
    }
  }
  return [...data, ...nav];
}

export function groupResults(results: SearchResult[]): SearchGroup[] {
  const capped = capResults(results);
  return GROUP_ORDER.map(({ type, label }) => ({
    label,
    results: capped.filter((r) => r.type === type),
  })).filter((g) => g.results.length > 0);
}

export function statusForQuery(query: string): string | null {
  const q = query.trim().toLowerCase();
  if (q.length < SEARCH_MIN_CHARS) return null;
  if ("confirmed".startsWith(q)) return "confirmed";
  if ("completed".startsWith(q)) return "completed";
  if ("cancelled".startsWith(q) || "canceled".startsWith(q)) return "cancelled";
  if ("no show".startsWith(q) || "no-show".startsWith(q) || "no_show".startsWith(q))
    return "no_show";
  return null;
}
