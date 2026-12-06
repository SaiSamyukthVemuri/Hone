import { firstOfMonthString } from "../../lib/booking/month-grid";
import { SELECTION_PARAM } from "../../lib/calendar/practitioner-selection";

export function everyoneQuery(practitionerIds: ReadonlyArray<string>): string {
  return `${SELECTION_PARAM}=${practitionerIds.join(",")}`;
}

export function dayUrl(day: string, practitionerIds: ReadonlyArray<string>): string {
  return `/calendar?view=day&day=${day}&${everyoneQuery(practitionerIds)}`;
}

export function weekUrl(day: string, practitionerIds: ReadonlyArray<string>): string {
  return `/calendar?view=week&day=${day}&${everyoneQuery(practitionerIds)}`;
}

export function monthUrl(day: string, practitionerIds: ReadonlyArray<string>): string {
  return `/calendar?view=month&month=${firstOfMonthString(day)}&day=${day}&${everyoneQuery(practitionerIds)}`;
}
