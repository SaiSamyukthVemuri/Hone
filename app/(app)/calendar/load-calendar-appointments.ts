import { getAppointmentsForRange } from "@/lib/booking/queries";
import { boundaryLookbackStartIso, crossesInto } from "@/lib/calendar/boundary-appointments";

export async function loadCalendarAppointments(studioId: string, startUtc: Date, endUtc: Date) {
  const rows = await getAppointmentsForRange(
    studioId,
    boundaryLookbackStartIso(startUtc),
    endUtc.toISOString(),
    { startsInOrCrosses: startUtc },
  );
  // Constraint: only starts in the period belong to the grid and its change fingerprint.
  const startMs = startUtc.getTime();
  const first = rows.findIndex(row => Date.parse(row.starts_at) >= startMs);
  if (first === 0) return { appointments: rows, boundaryCrossers: [] };
  const split = first === -1 ? rows.length : first;
  return {
    appointments: rows.slice(split),
    boundaryCrossers: crossesInto(rows.slice(0, split), startMs),
  };
}
