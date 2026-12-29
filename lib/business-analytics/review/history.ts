import { addDays, localDateString } from "@/lib/booking/tz";
import { type AssembleAppointment } from "@/lib/finance/statement-document-assemble";
import { isRealLocalDate } from "../period";
import { HORIZONS } from "./cohorts";

export type ReviewVisit = AssembleAppointment & { date: string };

export function analysisMonths(month: string, today: string) {
  if (!isRealLocalDate(month + "-01") || month >= today.slice(0, 7)) return null;
  const months = [month];
  while (months.length < 7) months.unshift(addDays(months[0] + "-01", -1).slice(0, 7));
  return months;
}

export function reviewHistory(rows: readonly AssembleAppointment[], timezone: string, today: string) {
  const ids = new Set<string>();
  const starts = new Set<string>();
  const visits: ReviewVisit[] = [];
  let overlaps = 0;
  let missingService = 0;
  let missingDuration = 0;
  let unresolved = 0;
  for (const row of rows) {
    const start = new Date(row.startsAt);
    if (!row.id || ids.has(row.id) || !row.clientId || !Number.isFinite(start.getTime())) return null;
    ids.add(row.id);
    const date = localDateString(start, timezone);
    if (date >= today || !["confirmed", "completed", "cancelled", "no_show"].includes(row.status)) return null;
    if (row.status === "confirmed") unresolved++;
    if (row.status === "completed") {
      const key = JSON.stringify([row.clientId, start.getTime()]);
      if (starts.has(key)) overlaps++;
      starts.add(key);
      if (!row.serviceId) missingService++;
      if (!row.durationMinutes || !Number.isSafeInteger(row.durationMinutes) || row.durationMinutes < 0) missingDuration++;
    }
    visits.push({ ...row, date });
  }
  return { visits, quality: { appointments: rows.length, overlaps, missingService, missingDuration, unresolved } };
}

export function reviewScope(visits: readonly ReviewVisit[], months: readonly string[]) {
  const selected = months.at(-1)!;
  const first = new Set<string>();
  const acquired = new Map<string, string>();
  const maxDays = Math.max(...HORIZONS);
  const relevant: ReviewVisit[] = [];
  const sourceIds: string[] = [];
  for (const v of visits) {
    const month = v.date.slice(0, 7);
    if (v.status === "completed" && !first.has(v.clientId)) {
      first.add(v.clientId);
      if (month === selected) {
        acquired.set(v.clientId, addDays(v.date, maxDays));
        sourceIds.push(v.id);
      }
    }
    const end = acquired.get(v.clientId);
    if ((month >= months[0] && month <= selected) || (v.status === "completed" && end && v.date < end)) relevant.push(v);
  }
  return { relevant, sourceIds, acquired };
}
