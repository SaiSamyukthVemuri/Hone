import { known, unknownBecause, type Fact, type FinancialUnknownCause } from "./financial-fact";

export const APPOINTMENT_STATUSES = [
  "confirmed",
  "completed",
  "cancelled",
  "no_show",
] as const;

export type AppointmentStatusName = (typeof APPOINTMENT_STATUSES)[number];

function isKnownStatus(value: string): value is AppointmentStatusName {
  return (APPOINTMENT_STATUSES as readonly string[]).includes(value);
}

export type CensusRow = { readonly status: string; readonly starts_at: string };

export type PartitionClaim = {
  readonly closed: boolean;
  readonly unrecognisedStatuses: readonly string[];
  readonly undatableConfirmed: number;
};

export type CalendarCensus = {
  readonly booked: Fact<number>;
  readonly stillToHappen: Fact<number>;
  readonly pastConfirmed: Fact<number>;
  readonly completed: Fact<number>;
  readonly cancelled: Fact<number>;
  readonly noShow: Fact<number>;
  readonly partition: PartitionClaim;
};

export function summarizeCalendar(
  rows: readonly CensusRow[],
  referenceInstant: Date,
): CalendarCensus {
  const reference = referenceInstant.getTime();
  const byStatus = new Map<AppointmentStatusName, number>();
  const unrecognised = new Set<string>();
  let stillToHappen = 0;
  let pastConfirmed = 0;
  let undatableConfirmed = 0;

  for (const row of rows) {
    if (!isKnownStatus(row.status)) {
      unrecognised.add(row.status);
      continue;
    }
    byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1);
    if (row.status !== "confirmed") continue;

    const startsAt = Date.parse(row.starts_at);
    if (Number.isNaN(startsAt)) {
      undatableConfirmed += 1;
      continue;
    }
    if (startsAt >= reference) stillToHappen += 1;
    else pastConfirmed += 1;
  }

  const count = (status: AppointmentStatusName) => known(byStatus.get(status) ?? 0);

  return {
    booked: known(rows.length),
    stillToHappen: known(stillToHappen),
    pastConfirmed: known(pastConfirmed),
    completed: count("completed"),
    cancelled: count("cancelled"),
    noShow: count("no_show"),
    partition: {
      closed: unrecognised.size === 0 && undatableConfirmed === 0,
      unrecognisedStatuses: [...unrecognised].sort(),
      undatableConfirmed,
    },
  };
}

export function unreadableCalendar(cause: FinancialUnknownCause): CalendarCensus {
  const absent = unknownBecause<number>(cause);
  return {
    booked: absent,
    stillToHappen: absent,
    pastConfirmed: absent,
    completed: absent,
    cancelled: absent,
    noShow: absent,
    partition: { closed: false, unrecognisedStatuses: [], undatableConfirmed: 0 },
  };
}
