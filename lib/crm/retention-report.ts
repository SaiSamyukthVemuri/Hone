/** One row per active client from a single studio's completed-visit history.
 * Both dates use that studio's calendar. A missing booking read is unknown.
 */
export type RetentionSnapshot = {
  studioId: string;
  clientId: string;
  lastVisitDate: string | null;
  hasFutureBooking: boolean | null;
};

function calendarDay(date: string): number {
  const midnight = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(midnight.getTime())
      || midnight.toISOString().slice(0, 10) !== date) {
    throw new RangeError("Expected a valid local calendar date");
  }
  return midnight.getTime() / 86_400_000;
}

function emptyCohort() {
  return { booked: 0, unbooked: 0, unknown: 0 };
}

/** Aggregate counts only. A booking gap is never permission to send a reminder. */
export function retentionReport(
  studioId: string,
  todayLocal: string,
  snapshots: readonly RetentionSnapshot[],
) {
  if (!studioId.trim()) throw new Error("Studio required");
  const today = calendarDay(todayLocal);
  const seen = new Set<string>();
  const cohorts = {
    days0To29: emptyCohort(),
    days30To59: emptyCohort(),
    days60To89: emptyCohort(),
    days90Plus: emptyCohort(),
  };
  let noCompletedVisit = 0;
  for (const row of snapshots) {
    if (row.studioId !== studioId) throw new Error("Mixed studio scope");
    if (!row.clientId.trim() || seen.has(row.clientId)) {
      throw new Error("Expected one snapshot per client");
    }
    seen.add(row.clientId);
    if (row.lastVisitDate === null) {
      noCompletedVisit++;
      continue;
    }
    const days = today - calendarDay(row.lastVisitDate);
    if (days < 0) throw new RangeError("Completed visit is in the future");
    let cohort = cohorts.days0To29;
    if (days >= 90) cohort = cohorts.days90Plus;
    else if (days >= 60) cohort = cohorts.days60To89;
    else if (days >= 30) cohort = cohorts.days30To59;

    if (row.hasFutureBooking === true) cohort.booked++;
    else if (row.hasFutureBooking === false) cohort.unbooked++;
    else cohort.unknown++;
  }
  return { cohorts, noCompletedVisit };
}
