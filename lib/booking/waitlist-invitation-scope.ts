export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type InvitationScope = {
  serviceId: string;
  startDate: string;
  endDate: string;
  allowedWeekdays: readonly number[] | null;
};

export type ScopeRefusal =
  | "service_not_in_scope"
  | "date_before_scope"
  | "date_after_scope"
  | "weekday_not_in_scope"
  | "unreadable_scope";

export type ScopeDecision =
  | { ok: true; localDate: string; weekday: number }
  | { ok: false; reason: ScopeRefusal };

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function isRealCalendarDate(value: string | null | undefined): boolean {
  if (typeof value !== "string") return false;
  const m = YMD.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1) return false;
  return day <= daysInMonth(year, month);
}

export function evaluateInvitationScope(args: {
  scope: InvitationScope;
  requestedServiceId: string;
  requestedStartsAt: Date;
  studioTimezone: string;
  localDateString: (d: Date, tz: string) => string;
  localDayOfWeek: (d: Date, tz: string) => number;
}): ScopeDecision {
  const { scope, requestedServiceId, requestedStartsAt, studioTimezone } = args;

  if (
    typeof scope.serviceId !== "string" ||
    scope.serviceId.length === 0 ||
    !isRealCalendarDate(scope.startDate) ||
    !isRealCalendarDate(scope.endDate) ||
    scope.startDate > scope.endDate ||
    !(requestedStartsAt instanceof Date) ||
    Number.isNaN(requestedStartsAt.getTime()) ||
    typeof studioTimezone !== "string" ||
    studioTimezone.length === 0
  ) {
    return { ok: false, reason: "unreadable_scope" };
  }

  const weekdays = scope.allowedWeekdays;
  if (weekdays !== null && weekdays !== undefined) {
    if (!Array.isArray(weekdays) || weekdays.length === 0) {
      return { ok: false, reason: "unreadable_scope" };
    }
    if (weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      return { ok: false, reason: "unreadable_scope" };
    }
  }

  if (requestedServiceId !== scope.serviceId) {
    return { ok: false, reason: "service_not_in_scope" };
  }

  const localDate = args.localDateString(requestedStartsAt, studioTimezone);
  if (localDate < scope.startDate) return { ok: false, reason: "date_before_scope" };
  if (localDate > scope.endDate) return { ok: false, reason: "date_after_scope" };

  const weekday = args.localDayOfWeek(requestedStartsAt, studioTimezone);
  if (weekdays !== null && weekdays !== undefined && !weekdays.includes(weekday)) {
    return { ok: false, reason: "weekday_not_in_scope" };
  }

  return { ok: true, localDate, weekday };
}
