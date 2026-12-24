import { dashboardDayHref } from "./day-navigation";
import type { PractitionerSelection } from "@/lib/calendar/practitioner-selection";

export const ROSTER_SCOPE_PARAM = "who";
export type RosterScope = "mine" | "everyone";
type Role = { isOwner: boolean };

export function defaultRosterScope({ isOwner }: Role): RosterScope {
  return isOwner ? "everyone" : "mine";
}

export function resolveRosterScope(raw: string | string[] | undefined, role: Role): RosterScope {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "mine" || v === "everyone" ? v : defaultRosterScope(role);
}

export function rosterScopeParam(scope: RosterScope, role: Role): RosterScope | null {
  return scope === defaultRosterScope(role) ? null : scope;
}

export function filterByRosterScope<T extends { practitioner: { id: string } | null }>(
  rows: readonly T[],
  scope: RosterScope,
  viewerId: string,
): T[] {
  return scope === "everyone" ? [...rows] : rows.filter((r) => r.practitioner?.id === viewerId);
}

export function rosterVisits<T extends { status: string; practitioner: { id: string } | null }>(
  rows: readonly T[],
  scope: RosterScope,
  viewerId: string,
): T[] {
  return filterByRosterScope(rows.filter((r) => r.status !== "cancelled"), scope, viewerId);
}

export function practitionerFilterForScope(scope: RosterScope, viewerId: string): string | null {
  return scope === "mine" ? viewerId : null;
}

export function rosterScopeHrefs(args: { day: string; todayLocal: string; period?: string | null; isOwner: boolean }): {
  mine: string;
  everyone: string;
} {
  const href = (scope: RosterScope) =>
    dashboardDayHref({ day: args.day, todayLocal: args.todayLocal, period: args.period, who: rosterScopeParam(scope, args) });
  return { mine: href("mine"), everyone: href("everyone") };
}

export function rosterInsightSelection(scope: RosterScope, viewerId: string): PractitionerSelection {
  return scope === "mine" ? { mode: "some", ids: new Set([viewerId]) } : { mode: "all", ids: new Set() };
}
