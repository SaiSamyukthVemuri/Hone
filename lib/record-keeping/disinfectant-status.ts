export type DisinfectantDueStatus =
  | "replaced"
  | "overdue"
  | "due_today"
  | "due_tomorrow"
  | "due_soon"
  | "scheduled"
  | "none";

export const DUE_SOON_DAYS = 7;

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function ymdToUtc(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((ymdToUtc(b) - ymdToUtc(a)) / 86_400_000);
}

export function disinfectantDueStatus(
  record: { date_discarded: string | null; discard_due_date: string | null },
  todayYmd: string,
  dueSoonDays: number = DUE_SOON_DAYS,
): DisinfectantDueStatus {
  if (record.date_discarded) return "replaced";
  const due = record.discard_due_date?.slice(0, 10);
  const today = todayYmd.slice(0, 10);
  if (!due || !YMD.test(due) || !YMD.test(today)) return "none";
  if (due < today) return "overdue";
  if (due === today) return "due_today";
  const daysLeft = daysBetween(today, due);
  if (daysLeft === 1) return "due_tomorrow";
  return daysLeft <= dueSoonDays ? "due_soon" : "scheduled";
}

export function isDisinfectantAlert(status: DisinfectantDueStatus): boolean {
  return status === "overdue" || status === "due_today" || status === "due_tomorrow" || status === "due_soon";
}

export function disinfectantStatusLabel(status: DisinfectantDueStatus): string {
  switch (status) {
    case "overdue":
      return "Overdue: replace now";
    case "due_today":
      return "Due today";
    case "due_tomorrow":
      return "Due tomorrow";
    case "due_soon":
      return "Due soon";
    default:
      return "";
  }
}
