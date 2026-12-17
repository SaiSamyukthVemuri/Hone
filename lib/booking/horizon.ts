import { addDays, localDateString } from "./tz";

export const PUBLIC_BOOKING_HORIZON_MONTHS_VALUES = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
] as const;
export type PublicBookingHorizonMonths =
  (typeof PUBLIC_BOOKING_HORIZON_MONTHS_VALUES)[number];

export const DEFAULT_PUBLIC_BOOKING_HORIZON_MONTHS: PublicBookingHorizonMonths = 3;

const DAYS_PER_HORIZON_MONTH = 31;

export function horizonDaysForMonths(
  months: PublicBookingHorizonMonths,
): number {
  return months * DAYS_PER_HORIZON_MONTH;
}

export function maxPublicBookingHorizonDays(): number {
  return (
    Math.max(...PUBLIC_BOOKING_HORIZON_MONTHS_VALUES) * DAYS_PER_HORIZON_MONTH
  );
}

function normalizeMonths(
  months: number | null | undefined,
): PublicBookingHorizonMonths {
  if (
    typeof months === "number" &&
    Number.isInteger(months) &&
    months >= 1 &&
    months <= 12
  ) {
    return months as PublicBookingHorizonMonths;
  }
  return DEFAULT_PUBLIC_BOOKING_HORIZON_MONTHS;
}

export type HorizonRange = {
  minDateStr: string;
  maxDateStr: string;
};

export function horizonRangeInStudioTz(
  tz: string,
  months: number | null | undefined,
): HorizonRange {
  const m = normalizeMonths(months);
  const todayLocal = localDateString(new Date(), tz);
  return {
    minDateStr: todayLocal,
    maxDateStr: addDays(todayLocal, horizonDaysForMonths(m)),
  };
}

export function isWithinPublicBookingHorizon(
  instant: Date,
  tz: string,
  months: number | null | undefined,
): boolean {
  const dateStr = localDateString(instant, tz);
  const { minDateStr, maxDateStr } = horizonRangeInStudioTz(tz, months);
  return dateStr >= minDateStr && dateStr <= maxDateStr;
}
