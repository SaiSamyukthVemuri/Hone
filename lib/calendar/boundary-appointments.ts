import { getAppointmentsForRange } from "@/lib/booking/queries";
import type { AppointmentWithPractitionerColor } from "@/lib/booking/queries";

const LOOKBACK_MS = 24 * 60 * 60 * 1000;

export function boundaryLookbackStartIso(periodStart: Date): string {
  return new Date(periodStart.getTime() - LOOKBACK_MS).toISOString();
}

export function crossesInto<T extends { ends_at: string }>(rows: ReadonlyArray<T>, periodStartMs: number): T[] {
  return rows.filter((r) => Date.parse(r.ends_at) > periodStartMs);
}

export async function getBoundaryCrossingAppointments(
  studioId: string,
  periodStart: Date,
): Promise<AppointmentWithPractitionerColor[]> {
  const periodStartIso = periodStart.toISOString();
  const rows = await getAppointmentsForRange(
    studioId,
    boundaryLookbackStartIso(periodStart),
    periodStartIso,
    { endsAfterIso: periodStartIso },
  );
  return crossesInto(rows, periodStart.getTime());
}
