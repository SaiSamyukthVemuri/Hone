// HON-48 (Sam decision 17): which view /calendar opens on.
//
// Day is the INITIAL view for a team studio (practitioner capacity on and more
// than one active practitioner). "Initial" is an entry with no calendar
// parameter at all: the nav link, the appointment back-link fallback, the
// upcoming list's "Calendar" link. Any ?view=, ?day=, ?week= or ?month= is an
// explicit choice and keeps its existing meaning, so a user's remembered view
// survives (every toggle, step and return link carries its view in the URL).
// A studio that is not a team calendar keeps the week. This changes which view
// renders, never which rows the viewer may read.

export type CalendarEntryParams = {
  view?: string;
  day?: string;
  week?: string;
  month?: string;
};

export function isInitialCalendarEntry(params: CalendarEntryParams): boolean {
  return (
    params.view === undefined &&
    params.day === undefined &&
    params.week === undefined &&
    params.month === undefined
  );
}

// One rule for every studio: a team calendar is capacity on with more than one
// active practitioner.
export function isTeamCalendar(
  capacityEnabled: boolean,
  activePractitioners: ReadonlyArray<unknown>,
): boolean {
  return capacityEnabled && activePractitioners.length > 1;
}

// HON-48: who gets the Day view at all. Every studio with at least one active
// practitioner, capacity on or off (Sam, 4 Dec 2026: the main studio Calendar
// offers Day). Until then a capacity-off studio with two or more practitioners,
// the pilot shape, was offered only Week and Month. The capacity flag no longer
// decides whether the tab exists; it still decides what the columns read
// (studio-wide hours and no dormant scoped blocks when off, lib/calendar/team-day.ts).
// Who may create in a column is one rule in both modes (teamColumnAllowsCreate). Day is still NOT the
// initial view unless isTeamCalendar says so, and week and month are unchanged.
// A studio with no active practitioner has no day to show.
export function hasDayView(activePractitioners: ReadonlyArray<unknown>): boolean {
  return activePractitioners.length >= 1;
}
