export type CalendarEntryParams = {
  view?: string;
  day?: string;
  week?: string;
  month?: string | string[];
};

export function isInitialCalendarEntry(params: CalendarEntryParams): boolean {
  return (
    params.view === undefined &&
    params.day === undefined &&
    params.week === undefined &&
    params.month === undefined
  );
}

export function isTeamCalendar(
  capacityEnabled: boolean,
  activePractitioners: ReadonlyArray<unknown>,
): boolean {
  return capacityEnabled && activePractitioners.length > 1;
}

export function hasDayView(activePractitioners: ReadonlyArray<unknown>): boolean {
  return activePractitioners.length >= 1;
}
