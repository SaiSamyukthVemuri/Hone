import { one, type RawParams } from "./business/period";

const NAMED = ["A to Z", "Z to A"] as const;
const DATED = ["oldest first", "newest first"] as const;
const COUNTED = ["lowest first", "highest first"] as const;
export const STUDIO_SORTS = {
  name: ["Studio name", NAMED], added: ["Date added", DATED], paid: ["Last successful payment", DATED], activity: ["Last activity", DATED],
  subscription: ["Subscription revenue", COUNTED], fees: ["Platform fee revenue", COUNTED], total: ["Total Hone revenue", COUNTED], lifetime: ["Lifetime revenue", COUNTED],
  tenure: ["Customer tenure", ["shortest first", "longest first"]],
} as const;
export type SortKey = keyof typeof STUDIO_SORTS;
export type SortBy<K extends SortKey = SortKey> = `${K}-${"asc" | "desc"}`;

export const sortOptions = <K extends SortKey>(keys: readonly K[]): [SortBy<K>, string][] =>
  keys.flatMap((key): [SortBy<K>, string][] => [[`${key}-asc`, `${STUDIO_SORTS[key][0]}, ${STUDIO_SORTS[key][1][0]}`], [`${key}-desc`, `${STUDIO_SORTS[key][0]}, ${STUDIO_SORTS[key][1][1]}`]]);
export const readSort = <K extends SortKey>(value: RawParams[string], keys: readonly K[], otherwise: SortBy<K>): SortBy<K> =>
  sortOptions(keys).find(([by]) => by === one(value))?.[0] ?? otherwise;
export const sortKey = <K extends SortKey>(by: SortBy<K>): K => by.split("-")[0] as K;

export const matches = (text: string, q: string): boolean => { const all = text.toLowerCase(); return q.toLowerCase().split(/\s+/).filter(Boolean).every((word) => all.includes(word)); };

type Named = { id: string | null; name: string };
const byName = (a: Named, b: Named) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.id ?? "").localeCompare(b.id ?? "");
// Constraint: null is unknown or never, and stands last in both directions.
export function sortStudios<T extends Named, K extends SortKey>(rows: readonly T[], by: SortBy<K>, valueOf: (row: T, key: K) => string | number | null): T[] {
  const key = sortKey(by);
  const turn = by.endsWith("-desc") ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (key === "name") return turn * byName(a, b);
    const [x, y] = [valueOf(a, key), valueOf(b, key)];
    if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0) || byName(a, b);
    return turn * (x < y ? -1 : x > y ? 1 : 0) || byName(a, b);
  });
}
