export const DAY_LABELS = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function weekdayLabel(dowIndex: number): string {
  return DAY_LABELS[dowIndex] ?? "";
}

export function monthDayLabel(date: string): string {
  const month = parseInt(date.slice(5, 7), 10);
  const day = parseInt(date.slice(8, 10), 10);
  const monthLabel = MONTHS_SHORT[month - 1] ?? "";
  return `${monthLabel} ${day}`;
}

export function weekRangeLabel(startStr: string, endStr: string): string {
  const sM = parseInt(startStr.slice(5, 7), 10);
  const sD = parseInt(startStr.slice(8, 10), 10);
  const sY = startStr.slice(0, 4);
  const eM = parseInt(endStr.slice(5, 7), 10);
  const eD = parseInt(endStr.slice(8, 10), 10);
  const eY = endStr.slice(0, 4);
  const sMonth = MONTHS_SHORT[sM - 1] ?? "";
  const eMonth = MONTHS_SHORT[eM - 1] ?? "";
  if (sY !== eY) {
    return `${sMonth} ${sD}, ${sY} – ${eMonth} ${eD}, ${eY}`;
  }
  if (sM !== eM) {
    return `${sMonth} ${sD} – ${eMonth} ${eD}, ${eY}`;
  }
  return `${sMonth} ${sD} – ${eD}, ${eY}`;
}

export function formatHourLabel(hour24: number): string {
  const period = hour24 >= 12 ? "PM" : "AM";
  const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${h12} ${period}`;
}

export const TIMED_BLOCK_LABEL: Record<string, string> = {
  lunch: "Lunch",
  break: "Break",
  meeting: "Meeting",
  emergency: "Emergency",
  personal: "Personal",
  training: "Training",
  admin: "Admin",
  other: "Unavailable",
};

const KNOWN_RECURRING_BREAK_LABELS: Record<string, string> = {
  lunch: "Lunch",
  break: "Break",
  admin: "Admin",
  other: "Break",
};

export function displayRecurringBreakLabel(
  rawLabel: string | null | undefined,
): string {
  if (!rawLabel) return "Break";
  const t = rawLabel.trim();
  if (t.length === 0) return "Break";
  const known = KNOWN_RECURRING_BREAK_LABELS[t.toLowerCase()];
  if (known) return known;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function displayBlockoutLabel(reason: string | null | undefined): string {
  const t = reason?.trim();
  return t && t.length > 0 ? t : "Blocked";
}

export function timeRangeLabel(
  start24: string,
  end24: string | null | undefined,
): string {
  const strip = (t: string) => t.replace(/^0(?=\d:)/, "");
  const start = strip(start24);
  const end = end24?.trim() ? strip(end24) : "";
  return end ? `${start}–${end}` : start;
}
