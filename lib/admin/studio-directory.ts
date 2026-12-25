import { LIFECYCLES, type LifecycleKey } from "./lifecycle";
import type { StudioRecord } from "./studios";

export const PLAN_GROUPS = { paid: "Paying", waiting: "Waiting for payment", unpaid: "Paused, unpaid", free: "Free access", ended: "Free access ended", canceled: "Canceled", none: "No plan", unknown: "Unknown" } as const;
export type PlanGroup = keyof typeof PLAN_GROUPS;
export const SORTS = { name: "Name", newest: "Newest", activity: "Last work" } as const;
export type Sort = keyof typeof SORTS;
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

// Constraint: without a known lifecycle nobody counts as paying or free.
export function planGroup({ kind, lifecycle }: Pick<StudioRecord, "kind" | "lifecycle">): PlanGroup {
  const holds = lifecycle.key !== "unknown";
  switch (kind.key) {
    case "canceled": return "canceled";
    case "paid": return !holds ? "unknown" : lifecycle.key === "paused" ? "unpaid" : "paid";
    case "standard": case "one_dollar": return "waiting";
    case "none": case "offer": return "none";
    case "unreadable": return "unknown";
    case "ending": case "complimentary": case "grandfathered": case "internal": case "free_until":
      return !holds ? "unknown" : lifecycle.key === "ended" ? "ended" : "free";
  }
}

export type DirectoryQuery = { q: string; status: LifecycleKey | null; plan: PlanGroup | null; seats: PlanName | null; deal: keyof typeof DEALS | null; country: keyof typeof COUNTRIES | null; used: keyof typeof USED | null; setup: keyof typeof SETUP | null; sort: Sort; page: number };
type Params = Record<string, string | string[] | undefined>;

const known = <T extends object>(value: unknown, of: T): keyof T | null => (typeof value === "string" && Object.hasOwn(of, value) ? value as keyof T : null);

export function directoryQuery(params: Params): DirectoryQuery {
  const page = Number(params.page);
  return {
    q: typeof params.q === "string" ? params.q.trim().slice(0, 100) : "",
    status: known(params.status, LIFECYCLES), plan: known(params.plan, PLAN_GROUPS), seats: known(params.seats, PLAN_NAMES), deal: known(params.deal, DEALS), country: known(params.country, COUNTRIES),
    used: known(params.used, USED), setup: known(params.setup, SETUP), sort: known(params.sort, SORTS) ?? "name",
    page: Number.isInteger(page) && page > 1 && page < 10_000 ? page : 1,
  };
}

export function directoryHref(query: Partial<DirectoryQuery>): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  for (const name of ["status", "plan", "seats", "deal", "country", "used", "setup"] as const) if (query[name]) params.set(name, query[name]);
  if (query.sort && query.sort !== "name") params.set("sort", query.sort);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  const text = params.toString();
  return "/admin/studios" + (text ? "?" + text : "");
}

const byName = (a: StudioRecord, b: StudioRecord) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id);
const worked = (s: StudioRecord) => (s.lastActivityAt === "unknown" || !s.lastActivityAt ? 0 : Date.parse(s.lastActivityAt));
const ORDER: Record<Sort, (a: StudioRecord, b: StudioRecord) => number> = {
  name: byName,
  newest: (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || byName(a, b),
  activity: (a, b) => worked(b) - worked(a) || byName(a, b),
};

export function findStudios(studios: readonly StudioRecord[], query: DirectoryQuery, now: number = Date.now()) {
  const words = query.q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = studios.filter((s) => {
    const text = [s.name, s.slug, s.ownerName, s.ownerEmail].join(" ").toLowerCase();
    return words.every((word) => text.includes(word)) && (!query.status || s.lifecycle.key === query.status) && (!query.plan || planGroup(s) === query.plan)
      && (!query.seats || planOf(s) === query.seats) && (!query.deal || dealOf(s) === query.deal) && (!query.country || countryOf(s) === query.country)
      && (!query.used || usedOf(s, now) === query.used) && (!query.setup || setupOf(s) === query.setup);
  }).sort(ORDER[query.sort]);
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const page = Math.min(query.page, pages);
  return { shown: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: found.length, page, pages };
}
