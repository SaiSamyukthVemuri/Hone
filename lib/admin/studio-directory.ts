import { LIFECYCLES, type LifecycleKey } from "./lifecycle";
import type { StudioRecord } from "./studios";

export const PLAN_GROUPS = { paid: "Paying", unpaid: "Paused, unpaid", free: "Free access", ended: "Free access ended", canceled: "Canceled", none: "No plan", unknown: "Unknown" } as const;
export type PlanGroup = keyof typeof PLAN_GROUPS;
export const SORTS = { name: "Name", newest: "Newest", activity: "Last work" } as const;
export type Sort = keyof typeof SORTS;
export const PAGE_SIZE = 50;

// Constraint: without a known lifecycle nobody counts as paying or free.
export function planGroup({ kind, lifecycle }: Pick<StudioRecord, "kind" | "lifecycle">): PlanGroup {
  const holds = lifecycle.key !== "unknown";
  switch (kind.key) {
    case "canceled": return "canceled";
    case "paid": return !holds ? "unknown" : lifecycle.key === "paused" ? "unpaid" : "paid";
    case "none": case "offer": return "none";
    case "unreadable": return "unknown";
    case "ending": case "complimentary": case "grandfathered": case "internal": case "free_until":
      return !holds ? "unknown" : lifecycle.key === "ended" ? "ended" : "free";
  }
}

export type DirectoryQuery = { q: string; status: LifecycleKey | null; plan: PlanGroup | null; sort: Sort; page: number };
type Params = Record<string, string | string[] | undefined>;

const known = <T extends object>(value: unknown, of: T): keyof T | null => (typeof value === "string" && Object.hasOwn(of, value) ? value as keyof T : null);

export function directoryQuery(params: Params): DirectoryQuery {
  const page = Number(params.page);
  return {
    q: typeof params.q === "string" ? params.q.trim().slice(0, 100) : "",
    status: known(params.status, LIFECYCLES), plan: known(params.plan, PLAN_GROUPS), sort: known(params.sort, SORTS) ?? "name",
    page: Number.isInteger(page) && page > 1 && page < 10_000 ? page : 1,
  };
}

export function directoryHref(query: Partial<DirectoryQuery>): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.status) params.set("status", query.status);
  if (query.plan) params.set("plan", query.plan);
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

export function findStudios(studios: readonly StudioRecord[], query: DirectoryQuery) {
  const words = query.q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = studios.filter((s) => {
    const text = [s.name, s.slug, s.ownerName, s.ownerEmail].join(" ").toLowerCase();
    return words.every((word) => text.includes(word)) && (!query.status || s.lifecycle.key === query.status) && (!query.plan || planGroup(s) === query.plan);
  }).sort(ORDER[query.sort]);
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const page = Math.min(query.page, pages);
  return { shown: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: found.length, page, pages };
}
