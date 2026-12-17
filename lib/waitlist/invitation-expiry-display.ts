import { invitationExpiryLabel } from "@/lib/waitlist/invitation-deadline";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const EXPIRING_SOON_WINDOW_MS = DAY_MS;

export function parseExpiry(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function timeRemainingLabel(expiresMs: number, nowMs: number): string | null {
  const left = expiresMs - nowMs;
  if (!(left > 0)) return null;
  if (left < MINUTE_MS) return "under 1 min";
  if (left >= DAY_MS) {
    const days = Math.floor(left / DAY_MS);
    const hours = Math.floor((left % DAY_MS) / HOUR_MS);
    return `${days} ${days === 1 ? "day" : "days"}${hours > 0 ? ` ${hours} h` : ""}`;
  }
  const hours = Math.floor(left / HOUR_MS);
  const minutes = Math.floor((left % HOUR_MS) / MINUTE_MS);
  if (hours === 0) return `${minutes} min`;
  return `${hours} h${minutes > 0 ? ` ${minutes} min` : ""}`;
}

export type RowExpiry =
  | { kind: "open"; label: string; remaining: string }
  | { kind: "deadline_passed"; label: string };

export function rowExpiry(expiresAt: unknown, timeZone: string | null | undefined, nowMs: number): RowExpiry | null {
  const ms = parseExpiry(expiresAt);
  if (ms === null) return null;
  const label = invitationExpiryLabel(new Date(ms), timeZone);
  const remaining = timeRemainingLabel(ms, nowMs);
  return remaining === null ? { kind: "deadline_passed", label } : { kind: "open", label, remaining };
}

export type ExpirySummary = {
  next: { label: string; remaining: string } | null;
  withinDay: number;
  open: number;
};

export function expirySummary(
  expiries: ReadonlyArray<unknown>,
  timeZone: string | null | undefined,
  nowMs: number,
): ExpirySummary {
  let next: number | null = null;
  let withinDay = 0;
  let open = 0;
  for (const value of expiries) {
    const ms = parseExpiry(value);
    if (ms === null || !(ms > nowMs)) continue;
    open += 1;
    if (ms - nowMs <= EXPIRING_SOON_WINDOW_MS) withinDay += 1;
    if (next === null || ms < next) next = ms;
  }
  return {
    next:
      next === null
        ? null
        : {
            label: invitationExpiryLabel(new Date(next), timeZone),
            remaining: timeRemainingLabel(next, nowMs) as string,
          },
    withinDay,
    open,
  };
}

export function summaryText(s: ExpirySummary): string | null {
  if (s.next === null) return null;
  const within = s.withinDay === 1 ? "1 expires" : `${s.withinDay} expire`;
  return `Next invitation expires ${s.next.label}, in ${s.next.remaining}. ${within} within 24 hours.`;
}
