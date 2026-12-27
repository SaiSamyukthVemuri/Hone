import { useMemo } from "react";
import { servedStudioClock } from "@/lib/booking/studio-clock";
import { localDateString } from "@/lib/booking/tz";
import type { DeskBookingOptions } from "@/lib/desk/booking";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { deskDays, deskDateLabel, deskRoster, type DeskView } from "./desk-period";

export function useDeskPeriod(
  date: string, view: DeskView, timezone: string,
  rows: DeskScheduleRow[], active: DeskBookingOptions["practitioners"] | undefined,
) {
  const clock = servedStudioClock(timezone);
  return useMemo(() => {
    const days = deskDays(date, view);
    const roster = deskRoster(active ?? [], rows);
    const monthDays = view === "month"
      ? days.map(day => ({ day, label: deskDateLabel(day, { dateStyle: "full" }) }))
      : [];

    const zone = clock?.timeZone ?? timezone;
    const dates = new Map<DeskScheduleRow, string[]>();
    function visitDays(row: DeskScheduleRow) {
      const known = dates.get(row);
      if (known) return known;
      const from = localDateString(new Date(row.startsAt), zone);
      const through = localDateString(new Date(Date.parse(row.endsAt) - 1), zone);
      const occupied = days.filter(d => d >= from && d <= through);
      dates.set(row, occupied);
      return occupied;
    }

    return { days, roster, monthDays, visitDays };
  }, [date, view, timezone, clock, rows, active]);
}
