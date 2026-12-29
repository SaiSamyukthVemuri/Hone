const APOSTROPHES_RE = /['‘’ʼ`]/g;
const COMBINING_MARKS_RE = /\p{M}+/gu;
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu;
const PHONE_SHAPED_RE = /^[\d\s()+.\-]+$/;

const MIN_PHONE_DIGITS = 3;

export function foldForSearch(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(COMBINING_MARKS_RE, "")
    .toLowerCase()
    .replace(APOSTROPHES_RE, "")
    .replace(NON_WORD_RE, " ")
    .trim();
}

export function searchTokens(value: string | null | undefined): string[] {
  const folded = foldForSearch(value);
  return folded.length === 0 ? [] : folded.split(" ");
}

function digitsOf(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

export function nationalDigits(value: string | null | undefined): string {
  const digits = digitsOf(value);
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

function isPhoneShaped(query: string): boolean {
  return PHONE_SHAPED_RE.test(query) && digitsOf(query).length >= MIN_PHONE_DIGITS;
}

export type SearchableClient = {
  name?: string | null;
  preferred_name?: string | null;
  legal_given_name?: string | null;
  legal_middle_name?: string | null;
  legal_family_name?: string | null;
  email?: string | null;
  phone?: string | null;
};

function searchTerms(value: string | null | undefined) {
  const words = searchTokens(value);
  return { words, joined: words.join("") };
}

type SearchTerms = ReturnType<typeof searchTerms>;
export type ClientNameCache = Map<string, SearchTerms>;

function matchesTerms(name: SearchTerms, query: SearchTerms): boolean {
  if (!query.words.length || !name.words.length) return false;
  return name.joined.includes(query.joined) ||
    query.words.every((q) => name.words.some((n) => n.startsWith(q)));
}

export function nameMatchesQuery(name: string | null | undefined, rawQuery: string): boolean {
  return matchesTerms(searchTerms(name), searchTerms(rawQuery));
}

export function prepareClientQuery(rawQuery: string) {
  const query = rawQuery.trim();
  return {
    lower: query.toLowerCase(),
    terms: searchTerms(query),
    phone: isPhoneShaped(query) ? { digits: digitsOf(query), national: nationalDigits(query) } : null,
  };
}

export function matchesClientSearch(
  client: SearchableClient,
  query: string | ReturnType<typeof prepareClientQuery>,
  names?: ClientNameCache,
): boolean {
  const { lower, terms, phone } = typeof query === "string" ? prepareClientQuery(query) : query;
  if (!lower) return true;
  const allNames = [
    client.name,
    client.preferred_name,
    client.legal_given_name,
    client.legal_middle_name,
    client.legal_family_name,
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
  let name = names?.get(allNames);
  if (!name) {
    name = searchTerms(allNames);
    names?.set(allNames, name);
  }
  if (matchesTerms(name, terms)) return true;

  if ((client.email ?? "").toLowerCase().includes(lower)) return true;
  if ((client.phone ?? "").toLowerCase().includes(lower)) return true;
  if (!phone) return false;
  return (
    digitsOf(client.phone).includes(phone.digits) ||
    nationalDigits(client.phone).includes(phone.national)
  );
}

export function clientMatchRank(client: SearchableClient, rawQuery: string): number {
  const query = foldForSearch(rawQuery);
  if (query.length === 0) return 0;
  const names = [client.name, client.preferred_name].map(foldForSearch).filter((n) => n.length > 0);
  if (names.some((n) => n === query)) return 0;
  if (names.some((n) => n.startsWith(query))) return 1;
  const tokens = searchTokens(rawQuery);
  if (names.some((n) => { const words = n.split(" "); return tokens.every((t) => words.some((w) => w.startsWith(t))); })) return 2;
  if (names.some((n) => nameMatchesQuery(n, rawQuery))) return 3;
  const lower = rawQuery.trim().toLowerCase();
  if ((client.email ?? "").toLowerCase().startsWith(lower)) return 4;
  if ((client.email ?? "").toLowerCase().includes(lower)) return 5;
  return 6;
}

export function sortByMatchRank<T extends SearchableClient & { id?: string }>(rows: readonly T[], rawQuery: string): T[] {
  return rows
    .map((row) => ({ row, rank: clientMatchRank(row, rawQuery) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.row.name ?? "").localeCompare(b.row.name ?? "") ||
        (a.row.id ?? "").localeCompare(b.row.id ?? ""),
    )
    .map((x) => x.row);
}

export const NON_ASCII_NAME_REGEX = "[^ -~]";

export function nameCandidatePatterns(rawQuery: string): string[] {
  const tokens = searchTokens(rawQuery);
  if (tokens.some((token) => /[^a-z0-9]/.test(token))) return [];
  return tokens.map((token) => `%${[...token].join("%")}%`);
}

export function hasNameQuery(rawQuery: string): boolean {
  return searchTokens(rawQuery).length > 0;
}

export function phoneCandidatePattern(rawQuery: string): string | null {
  const query = rawQuery.trim();
  if (!isPhoneShaped(query)) return null;
  return `%${[...nationalDigits(query)].join("%")}%`;
}
