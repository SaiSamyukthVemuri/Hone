import { isClosed, isPaying, type Book, type BookStudio, type Standing, type StudioRole, type SubscriptionChange } from "./definitions";
import { endOfDay, one, startOfDay, type DayRange, type RawParams } from "./period";
import { readPage } from "./transactions";

// Constraint: the one definition of these groups. Every studio is in exactly one, so together they are all studios.
export const STUDIO_KINDS = {
  paid: { label: "Paid", tone: "success", means: "A paid subscription that runs, in any currency. With a planned end it counts until that day. With a failed payment it counts for seven days." },
  complimentary: { label: "Complimentary", tone: "info", means: "Free access that Hone gives, by an accepted agreement or a grant." },
  legacy: { label: "Legacy", tone: "neutral", means: "An existing studio with no subscription and no accepted agreement." },
  inactive: { label: "Inactive", tone: "neutral", means: "Suspended or archived, or nobody used Hone in the last 30 days. A studio that pays stays in Paid, unless Hone suspended or archived it." },
  other: { label: "None of these", tone: "warning", means: "Hone's own studio, a first payment still to come, a payment more than seven days late, paused billing, access that ended, or a fact that could not be read. The row says which." },
} as const;
export type StudioKind = keyof typeof STUDIO_KINDS;
export const STUDIO_GROUPS = { all: "All", ...(Object.fromEntries(Object.entries(STUDIO_KINDS).map(([key, { label }]) => [key, label])) as Record<StudioKind, string>), used: "Used in 30 days", new: "New" } as const;
export type StudioGroup = keyof typeof STUDIO_GROUPS;
export type UsersQuery = { show: StudioGroup; q: string; page: number };
export const readUsersQuery = (params: RawParams): UsersQuery =>
  ({ show: Object.hasOwn(STUDIO_GROUPS, one(params.show)) ? (one(params.show) as StudioGroup) : "all", q: one(params.q).trim().slice(0, 100), page: readPage(params.page) });

const DAY_MS = 86_400_000;
const ACTIVE_MS = 30 * DAY_MS;
const GRACE_MS = 7 * DAY_MS;
const OTHER = { internal: "Hone's own", waiting: "Waiting for payment", unpaid: "Payment more than 7 days late", ended: "Free access ended", canceled: "Canceled", paid: "No payment on record", past_due: "No payment on record", unknown: "Could not be read" } as const;
const ACCESS = { subscription: "paid", free: "free", internal: "internal", none: "none" } as const;

type Kind = { kind: StudioKind; note: string | null };
// Constraint: "people" is null when people or subscriptions could not be read. That is never the same as nobody.
export function kindOf(studio: BookStudio, change: SubscriptionChange | null, people: { count: number; active: number } | null, asOf: number): Kind {
  const ground = studio.ground ?? ACCESS[studio.access];
  if (isClosed(studio)) return { kind: "inactive", note: ground === "suspended" ? "Suspended" : "Archived" };
  if (ground === "closure_unread") return { kind: "other", note: OTHER.unknown };
  if (ground !== "internal") {
    if (isPaying(change ?? undefined)) return { kind: "paid", note: change!.endsAt ? "Ending" : null };
    if (change?.state === "past_due" && asOf - Date.parse(change.at) < GRACE_MS) return { kind: "paid", note: "Payment failed" };
  }
  if (!people) return { kind: "other", note: OTHER.unknown };
  if (people.active === 0) return { kind: "inactive", note: people.count === 0 ? "Nobody has a place" : "Not used in 30 days" };
  if (ground === "unknown") return { kind: "other", note: OTHER.unknown };
  if (ground !== "internal") {
    if (change?.state === "past_due") return { kind: "other", note: OTHER.unpaid };
    if (change?.state === "paused") return { kind: "other", note: "Billing paused" };
    if (change?.state === "active" || ground === "free") return { kind: "complimentary", note: null };
    if (ground === "none") return change ? { kind: "other", note: OTHER.canceled } : { kind: "legacy", note: null };
    if (change) return { kind: "other", note: OTHER.canceled };
  }
  return { kind: "other", note: OTHER[ground as keyof typeof OTHER] };
}

export type StudioUse = { studio: BookStudio; kind: StudioKind; note: string | null; groups: StudioGroup[]; roles: Record<StudioRole, number>; active: number; lastUsedAt: string | null; lastUsedUnread: boolean };
export function studioUse(book: Book, studios: readonly BookStudio[], at: Standing, period: DayRange): StudioUse[] {
  const now = Date.parse(book.now);
  const asOf = Math.min(now, endOfDay(period.to));
  return studios.map((studio): StudioUse => {
    const people = book.people && book.people.filter((q) => q.studioId === studio.id);
    const roles = { owner: 0, practitioner: 0, receptionist: 0 };
    for (const p of people ?? []) roles[p.role] += 1;
    const active = isClosed(studio) ? 0 : (people ?? []).filter((p) => p.lastUsedAt !== null && Date.parse(p.lastUsedAt) >= now - ACTIVE_MS).length;
    const made = Date.parse(studio.createdAt);
    const own = kindOf(studio, at.get(studio.id) ?? null, people && !book.unread.includes("subscriptions") ? { count: people.length, active } : null, asOf);
    const groups: StudioGroup[] = ["all", own.kind];
    if (active > 0) groups.push("used");
    if (made >= startOfDay(period.from) && made < endOfDay(period.to)) groups.push("new");
    const lastUsedUnread = !people || people.some((p) => p.lastUsedUnread);
    return { studio, ...own, groups, roles, active, lastUsedUnread, lastUsedAt: lastUsedUnread ? null : (people ?? []).map((p) => p.lastUsedAt).filter((used) => used !== null).sort().at(-1) ?? null };
  }).sort((a, b) => a.studio.name.localeCompare(b.studio.name));
}

// Constraint: each person is in one group, so the groups add up to the total; Inactive only when there is no other.
export function peopleByKind(book: Book, list: readonly StudioUse[]): Record<StudioKind, number> | null {
  if (!book.people) return null;
  const kinds = new Map(list.map((s) => [s.studio.id, s.kind]));
  const count = { paid: 0, complimentary: 0, legacy: 0, inactive: 0, other: 0 };
  const seen = new Set<string>();
  for (const kind of ["paid", "complimentary", "legacy", "other", "inactive"] as const)
    for (const p of book.people) if (kinds.get(p.studioId) === kind && !seen.has(p.key)) { seen.add(p.key); count[kind] += 1; }
  return count;
}
