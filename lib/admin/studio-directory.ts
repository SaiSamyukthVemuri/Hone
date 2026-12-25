import type { Ground } from "./business/definitions";
import { closedAs, LIFECYCLES, type LifecycleKey } from "./lifecycle";
import { knownAmount, type StudioRevenue } from "./business/studio-revenue";
import { matches, readSort, sortKey, sortStudios, type SortBy } from "./studio-find";
import type { StudioRecord } from "./studios";

export const PLAN_GROUPS = { paid: "Paying", past_due: "Past due, still open", waiting: "Waiting for payment", unpaid: "Paused, unpaid", free: "Free access", internal: "Hone's own", ended: "Free access ended", canceled: "Canceled", none: "No plan", unknown: "Unknown" } as const;
export type PlanGroup = keyof typeof PLAN_GROUPS;
export const DIRECTORY_SORTS = ["name", "added", "activity", "paid", "subscription", "fees", "total", "tenure"] as const;
type DirectorySort = (typeof DIRECTORY_SORTS)[number];
export type MoneySort = Exclude<DirectorySort, "name" | "added" | "activity">;
export type DirectoryMoney = ReadonlyMap<string, StudioRevenue>;
export function moneySort(by: SortBy<DirectorySort>): MoneySort | null {
  const key = sortKey(by);
  return key === "name" || key === "added" || key === "activity" ? null : key;
}
export const isAmount = (key: MoneySort): key is "subscription" | "fees" | "total" => key !== "paid" && key !== "tenure";
// Constraint: null when Hone has no such payment on record, or when zero would be a guess.
export function lifetimeFigure(row: StudioRevenue | undefined, key: MoneySort): string | number | null {
  return !row ? null : key === "paid" ? row.lastPaidAt : key === "tenure" ? row.tenureDays : knownAmount(row, row.lifetime[key]);
}
export const PAGE_SIZE = 50;
export const PLAN_NAMES = { solo: "Solo", studio: "Studio", none: "No plan" } as const;
export const DEALS = { paid: "Standard price", one_dollar: "$1 per month", complimentary: "Complimentary", free_until: "Free until a date", grandfathered: "Grandfathered", internal: "Internal", offer: "Offer waiting", none: "None" } as const;
export const COUNTRIES = { CA: "Canada", US: "United States", none: "Not known" } as const;
export const USED = { week: "Last 7 days", month: "Last 30 days", older: "Longer ago", never: "Never" } as const;
export const SETUP = { done: "Finished", open: "Not finished", waiting: "Owner has not joined" } as const;

type PlanName = keyof typeof PLAN_NAMES;
export const planOf = (s: Pick<StudioRecord, "plan">): PlanName => s.plan ?? "none";
export const dealOf = ({ kind }: Pick<StudioRecord, "kind">): keyof typeof DEALS | null =>
  kind.key === "unreadable" ? null : kind.key === "canceled" ? "none" : kind.key === "ending" ? "complimentary" : kind.dollar ? "one_dollar" : kind.key === "standard" ? "paid" : kind.key;
export const setupOf = ({ joined, missing }: Pick<StudioRecord, "joined" | "missing">): keyof typeof SETUP => (!joined ? "waiting" : missing.length > 0 ? "open" : "done");
export function usedOf({ lastActivityAt: at }: Pick<StudioRecord, "lastActivityAt">, now: number): keyof typeof USED | null {
  if (at === "unknown") return null;
  if (!at) return "never";
  const days = (now - Date.parse(at)) / 86_400_000;
  return days <= 7 ? "week" : days <= 30 ? "month" : "older";
}
const countryOf = ({ country }: Pick<StudioRecord, "country">): keyof typeof COUNTRIES => (country === "CA" || country === "US" ? country : "none");

// Constraint: no lifecycle means neither paying nor free. A failed payment is past due, never paying.
export function planGroup({ kind, lifecycle, subscription }: Pick<StudioRecord, "kind" | "lifecycle" | "subscription">): PlanGroup {
  const holds = lifecycle.key !== "unknown";
  switch (kind.key) {
    case "canceled": return "canceled";
    case "paid": return !holds ? "unknown" : lifecycle.key === "paused" ? "unpaid" : subscription && subscription !== "unknown" && subscription.status === "paused" ? "unpaid" : subscription && subscription !== "unknown" && subscription.status === "past_due" ? "past_due" : "paid";
    case "internal": return !holds ? "unknown" : "internal";
    case "standard": case "one_dollar": return "waiting";
    case "none": case "offer": return "none";
    case "unreadable": return "unknown";
    case "ending": case "complimentary": case "grandfathered": case "free_until":
      return !holds ? "unknown" : lifecycle.key === "ended" ? "ended" : "free";
  }
}

export const groundOf = (studio: Pick<StudioRecord, "kind" | "lifecycle" | "subscription">, closuresRead: boolean): Ground => closedAs(studio.lifecycle) ?? (closuresRead ? planGroup(studio) : "closure_unread");

export type DirectoryQuery = { q: string; status: LifecycleKey | null; plan: PlanGroup | null; seats: PlanName | null; deal: keyof typeof DEALS | null; country: keyof typeof COUNTRIES | null; used: keyof typeof USED | null; setup: keyof typeof SETUP | null; sort: SortBy<DirectorySort>; currency: string; page: number };
type Params = Record<string, string | string[] | undefined>;

const known = <T extends object>(value: unknown, of: T): keyof T | null => (typeof value === "string" && Object.hasOwn(of, value) ? value as keyof T : null);

export function directoryQuery(params: Params): DirectoryQuery {
  const page = Number(params.page);
  return {
    q: typeof params.q === "string" ? params.q.trim().slice(0, 100) : "",
    status: known(params.status, LIFECYCLES), plan: known(params.plan, PLAN_GROUPS), seats: known(params.seats, PLAN_NAMES), deal: known(params.deal, DEALS), country: known(params.country, COUNTRIES),
    used: known(params.used, USED), setup: known(params.setup, SETUP), sort: readSort(params.sort, DIRECTORY_SORTS, "name-asc"), currency: typeof params.currency === "string" && /^[A-Z]{3}$/.test(params.currency) ? params.currency : "USD",
    page: Number.isInteger(page) && page > 1 && page < 10_000 ? page : 1,
  };
}

export function directoryHref(query: Partial<DirectoryQuery>): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  for (const name of ["status", "plan", "seats", "deal", "country", "used", "setup"] as const) if (query[name]) params.set(name, query[name]);
  if (query.sort && query.sort !== "name-asc") params.set("sort", query.sort);
  const money = query.sort ? moneySort(query.sort) : null;
  if (query.currency && query.currency !== "USD" && money && isAmount(money)) params.set("currency", query.currency);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  const text = params.toString();
  return "/admin/studios" + (text ? "?" + text : "");
}

const valueOf = (money: DirectoryMoney) => (s: StudioRecord, key: DirectorySort): string | number | null =>
  key === "name" ? s.name : key === "added" ? Date.parse(s.createdAt) : key === "activity" ? (s.lastActivityAt === "unknown" || !s.lastActivityAt ? null : Date.parse(s.lastActivityAt)) : lifetimeFigure(money.get(s.id), key);

export function findStudios(studios: readonly StudioRecord[], query: DirectoryQuery, now: number = Date.now(), money: DirectoryMoney = new Map()) {
  const found = sortStudios(studios.filter((s) => {
    return matches([s.name, s.slug, s.ownerName, s.ownerEmail].join(" "), query.q) && (!query.status || s.lifecycle.key === query.status) && (!query.plan || planGroup(s) === query.plan)
      && (!query.seats || planOf(s) === query.seats) && (!query.deal || dealOf(s) === query.deal) && (!query.country || countryOf(s) === query.country)
      && (!query.used || usedOf(s, now) === query.used) && (!query.setup || setupOf(s) === query.setup);
  }), query.sort, valueOf(money));
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const page = Math.min(query.page, pages);
  return { shown: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: found.length, page, pages };
}
