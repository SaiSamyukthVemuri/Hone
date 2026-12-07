import { foldForSearch } from "@/lib/clients/name-search";

export const MAX_DIRECTORY_QUERY_LENGTH = 80;
const MIN_PHONE_DIGITS = 3;
const PHONE_SHAPED_RE = /^[\d\s()+.\-]+$/;

export type DirectorySearchable = {
  displayName: string;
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

export function matchesDirectoryQuery(row: DirectorySearchable, rawQuery: string): boolean {
  const query = normalizeDirectoryQuery(rawQuery);
  if (query.length === 0) return true;

  const words = foldedWords(query);
  if (words.length > 0) {
    const shown = foldForSearch(row.displayName);
    if (shown.length > 0 && words.every((w) => shown.includes(w))) return true;
  }

  const lower = query.toLowerCase();
  if ((row.email ?? "").toLowerCase().includes(lower)) return true;

  if (PHONE_SHAPED_RE.test(query) && digitsOf(query).length >= MIN_PHONE_DIGITS) {
    const phone = row.phone ?? "";
    if (phone.length === 0) return false;
    return (
      digitsOf(phone).includes(digitsOf(query)) ||
      nationalDigits(phone).includes(nationalDigits(query))
    );
  }
  return false;
}

export function directoryMatchRank(row: DirectorySearchable, rawQuery: string): number {
  const query = normalizeDirectoryQuery(rawQuery);
  if (query.length === 0) return 0;
  const words = foldedWords(query);
  const shown = foldForSearch(row.displayName);
  if (words.length > 0 && shown.length > 0 && words.every((w) => shown.includes(w))) {
    const folded = words.join(" ");
    if (shown === folded) return 0;
    if (shown.startsWith(folded)) return 1;
    const shownWords = shown.split(" ");
    if (words.every((w) => shownWords.some((sw) => sw.startsWith(w)))) return 2;
    return 3;
  }
  if ((row.email ?? "").toLowerCase().includes(query.toLowerCase())) return 4;
  return 5;
}

export function directorySortKey(row: { displayName: string }): string {
  return foldForSearch(row.displayName);
}
