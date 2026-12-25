import type { Book, BookStudio, StudioRole, SubscriptionRow } from "./definitions";
import { endOfDay, one, startOfDay, type DayRange, type RawParams } from "./period";
import { readPage } from "./transactions";

export const STUDIO_GROUPS = { all: "All", active: "Active", inactive: "Inactive", new: "New", paying: "Paying", free: "Free" } as const;
export type StudioGroup = keyof typeof STUDIO_GROUPS;
export type UsersQuery = { show: StudioGroup; q: string; page: number };
export const readUsersQuery = (params: RawParams): UsersQuery =>
  ({ show: Object.hasOwn(STUDIO_GROUPS, one(params.show)) ? (one(params.show) as StudioGroup) : "all", q: one(params.q).trim().slice(0, 100), page: readPage(params.page) });

const ACTIVE_MS = 30 * 86_400_000;
export type StudioUse = { studio: BookStudio; groups: StudioGroup[]; roles: Record<StudioRole, number>; active: number; lastUsedAt: string | null };
export function studioUse(book: Book, eligible: readonly SubscriptionRow[], period: DayRange): StudioUse[] {
  const since = Date.parse(book.now) - ACTIVE_MS;
  return eligible.map(({ studio, groups }): StudioUse => {
    const people = (book.people ?? []).filter((p) => p.studioId === studio.id);
    const roles = { owner: 0, practitioner: 0, receptionist: 0 };
    for (const p of people) roles[p.role] += 1;
    const active = people.filter((p) => p.lastUsedAt !== null && Date.parse(p.lastUsedAt) >= since).length;
    const made = Date.parse(studio.createdAt);
    const own: StudioGroup[] = ["all", active > 0 ? "active" : "inactive"];
    if (made >= startOfDay(period.from) && made < endOfDay(period.to)) own.push("new");
    if (groups.includes("paying")) own.push("paying");
    if (groups.includes("free")) own.push("free");
    return { studio, groups: own, roles, active, lastUsedAt: people.map((p) => p.lastUsedAt).filter((at) => at !== null).sort().at(-1) ?? null };
  }).sort((a, b) => a.studio.name.localeCompare(b.studio.name));
}
