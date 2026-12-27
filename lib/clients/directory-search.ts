import { foldForSearch } from "@/lib/clients/name-search";

export const MAX_DIRECTORY_QUERY_LENGTH = 80;
const MIN_PHONE_DIGITS = 3;
const PHONE_SHAPED_RE = /^[\d\s()+.\-]+$/;

export type DirectorySearchable = {
  displayName: string;
  searchNames?: ReadonlyArray<string>;
  email: string | null;
  phone: string | null;
};

export function normalizeDirectoryQuery(raw: string | null | undefined): string {
  return (raw ?? "").trim().slice(0, MAX_DIRECTORY_QUERY_LENGTH);
}

function digitsOf(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

function nationalDigits(value: string | null | undefined): string {
  const digits = digitsOf(value);
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

function foldedWords(value: string): string[] {
  const folded = foldForSearch(value);
  return folded.length === 0 ? [] : folded.split(" ");
}

export function rankFoldedDirectoryName(name: string, folded: string, words: readonly string[]): number {
  if (words.length === 0 || name.length === 0 || !words.every((w) => name.includes(w))) return Infinity;
  if (name === folded) return 0;
  if (name.startsWith(folded)) return 1;
  const nameWords = name.split(" ");
  return words.every((w) => nameWords.some((nw) => nw.startsWith(w))) ? 2 : 3;
}

export function prepareDirectorySearch(rawQuery: string): (row: DirectorySearchable) => number | null {
  const query = normalizeDirectoryQuery(rawQuery);
  if (query.length === 0) return () => 0;
  const words = foldedWords(query);
  const folded = words.join(" ");
  const lower = query.toLowerCase();
  const digits = PHONE_SHAPED_RE.test(query) ? digitsOf(query) : "";
  const national = nationalDigits(digits);

  return (row) => {
    let best = Infinity;
    if (words.length) {
      for (const name of row.searchNames ?? [row.displayName]) {
        best = Math.min(best, rankFoldedDirectoryName(foldForSearch(name), folded, words));
        if (best === 0) return best;
      }
    }
    if (best !== Infinity) return best;
    if ((row.email ?? "").toLowerCase().includes(lower)) return 4;
    if (digits.length >= MIN_PHONE_DIGITS && row.phone &&
      (digitsOf(row.phone).includes(digits) || nationalDigits(row.phone).includes(national))) return 5;
    return null;
  };
}

export function matchesDirectoryQuery(row: DirectorySearchable, rawQuery: string): boolean {
  return prepareDirectorySearch(rawQuery)(row) !== null;
}

export function directoryMatchRank(row: DirectorySearchable, rawQuery: string): number {
  return prepareDirectorySearch(rawQuery)(row) ?? 5;
}

export function directorySortKey(row: { displayName: string }): string {
  return foldForSearch(row.displayName);
}
