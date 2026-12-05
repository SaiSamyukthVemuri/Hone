// HON-48 B1: "Mine / Everyone" on the Dashboard's Today roster and the unfinished-visits list.
//
// PRESENTATION ONLY. Every read behind these lists stays exactly as it was: studio-scoped, under the viewer's own session (RLS).
// "Mine" narrows what the viewer can already read to the appointments assigned to them; it never asks for anything wider, and
// "Everyone" is simply the unnarrowed read. It grants nothing and hides nothing the viewer could not open elsewhere.
//
// DEFAULTS follow the role: a practitioner starts on their own day (Mine), an owner on the studio's (Everyone).
// THE CHOICE lives in the URL (`?who=`), like `period` and `day` beside it: shareable, Back works, no client or stored state.
// The viewer's default is omitted from the URL, so the canonical address stays /dashboard.

import { dashboardDayHref } from "./day-navigation";
import type { PractitionerSelection } from "@/lib/calendar/practitioner-selection";

export const ROSTER_SCOPE_PARAM = "who";
export type RosterScope = "mine" | "everyone";
type Role = { isOwner: boolean };

export function defaultRosterScope({ isOwner }: Role): RosterScope {
  return isOwner ? "everyone" : "mine";
}

/** The scope for this view: an exact `mine` or `everyone` from the URL, otherwise the role default. Never throws. */
export function resolveRosterScope(raw: string | string[] | undefined, role: Role): RosterScope {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "mine" || v === "everyone" ? v : defaultRosterScope(role);
}

/** The value to put in the URL for this scope, or null when it is the viewer's default. */
export function rosterScopeParam(scope: RosterScope, role: Role): RosterScope | null {
  return scope === defaultRosterScope(role) ? null : scope;
}

/** Narrow already-read rows to the viewer's own for Mine; Everyone returns the rows untouched. */
export function filterByRosterScope<T extends { practitioner: { id: string } | null }>(
  rows: readonly T[],
  scope: RosterScope,
  viewerId: string,
): T[] {
  return scope === "everyone" ? [...rows] : rows.filter((r) => r.practitioner?.id === viewerId);
}

/** For a reader that narrows in its query: the practitioner id for Mine, null (no narrowing) for Everyone. */
export function practitionerFilterForScope(scope: RosterScope, viewerId: string): string | null {
  return scope === "mine" ? viewerId : null;
}

/** The two switch targets for the dashboard day being shown: same day and period, each scope's own URL. */
export function rosterScopeHrefs(args: { day: string; todayLocal: string; period?: string | null; isOwner: boolean }): {
  mine: string;
  everyone: string;
} {
  const href = (scope: RosterScope) =>
    dashboardDayHref({ day: args.day, todayLocal: args.todayLocal, period: args.period, who: rosterScopeParam(scope, args) });
  return { mine: href("mine"), everyone: href("everyone") };
}

/**
 * The Booked-time selection for this scope (lib/calendar/time-insights.ts): Mine counts only the viewer's appointments, including
 * one that began the day before and crosses into this day (read separately from the roster); Everyone counts all.
 */
export function rosterInsightSelection(scope: RosterScope, viewerId: string): PractitionerSelection {
  return scope === "mine" ? { mode: "some", ids: new Set([viewerId]) } : { mode: "all", ids: new Set() };
}
