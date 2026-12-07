import { addDays } from "@/lib/booking/tz";
import { studioLocalDateInstant } from "@/lib/waitlist/studio-local-date";

export type DayParse =
  | { ok: true; day: string }
  | { ok: false; reason: "missing" | "invalid" };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseSelectedDay(raw: string | undefined | null): DayParse {
  if (!raw) return { ok: false, reason: "missing" };
  if (!DAY.test(raw)) return { ok: false, reason: "invalid" };
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, day: raw };
}

export type DayBounds = { fromUtc: string; toUtcExclusive: string };

export function selectedDayBounds(day: string, timezone: string): DayBounds | null {
  if (!parseSelectedDay(day).ok) return null;
  const fromUtc = studioLocalDateInstant(day, timezone);
  if (fromUtc === null) return null;
  const toUtcExclusive = studioLocalDateInstant(addDays(day, 1), timezone);
  if (toUtcExclusive === null) return null;
  return { fromUtc, toUtcExclusive };
}

export type SelectableSession = {
  id: string;
  client_id: string;
  studio_id: string;
  started_at: string;
  deleted_at: string | null;
};

export type SelectedDay<T extends SelectableSession> =
  | { kind: "empty"; day: string; clientId: string }
  // The day's bounds could not be resolved (bad timezone/date). NOT an empty day.
  | { kind: "unavailable"; day: string; clientId: string; reason: "unresolvable_day" | "malformed_rows" | "missing_scope" }
  | { kind: "sessions"; day: string; clientId: string; sessions: T[] };

export function selectSessionsForDay<T extends SelectableSession>(
  sessions: readonly T[],
  scope: { studioId: string; clientId: string; day: string; timezone: string },
): SelectedDay<T> {
  if (scope.studioId.length === 0 || scope.clientId.length === 0) {
    return { kind: "unavailable", day: scope.day, clientId: scope.clientId, reason: "missing_scope" };
  }
  for (const s of sessions) {
    if (
      typeof s.id !== "string" || typeof s.studio_id !== "string" || typeof s.client_id !== "string" ||
      typeof s.started_at !== "string" || s.deleted_at === undefined
    ) {
      return { kind: "unavailable", day: scope.day, clientId: scope.clientId, reason: "malformed_rows" };
    }
  }
  const bounds = selectedDayBounds(scope.day, scope.timezone);
  if (bounds === null) {
    return { kind: "unavailable", day: scope.day, clientId: scope.clientId, reason: "unresolvable_day" };
  }
  const { fromUtc, toUtcExclusive } = bounds;
  const from = Date.parse(fromUtc);
  const to = Date.parse(toUtcExclusive);
  const kept = sessions
    .filter((s) => {
      if (s.studio_id !== scope.studioId) return false;
      if (s.client_id !== scope.clientId) return false;
      if (s.deleted_at !== null) return false;
      const t = Date.parse(s.started_at);
      return Number.isFinite(t) && t >= from && t < to;
    })
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return kept.length === 0
    ? { kind: "empty", day: scope.day, clientId: scope.clientId }
    : { kind: "sessions", day: scope.day, clientId: scope.clientId, sessions: kept };
}
