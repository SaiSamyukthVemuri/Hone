import { expect } from "vitest";
import { addDays, localDateString, localDayStartUtc, localTimeString, utcInstantFromLocal } from "@/lib/booking/tz";
import { decideReminderSend, dueStartRanges, reminderDispatchAllowed, smsReminderScanWindowIso, wallClockToInstant } from "@/lib/sms/reminder-quiet-hours";

// Shared, dependency-free specification for the time zone properties.

export const TZ_ZONES = [
  "America/Toronto", "America/Vancouver", "America/St_Johns", "America/Halifax", "Europe/London", "Europe/Berlin",
  "Australia/Sydney", "Australia/Lord_Howe", "Pacific/Auckland", "Pacific/Chatham", "America/Santiago", "America/Havana",
  "Asia/Kolkata", "Asia/Tokyo", "UTC",
] as const;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// Days around every 2027 offset change in the zone, plus two ordinary days.
const changeCache = new Map<string, number[]>();
export function changeDays(tz: string): string[] {
  let changes = changeCache.get(tz);
  if (!changes) {
    changes = [];
    const off = (ms: number) => Date.parse(`${localDateString(new Date(ms), tz)}T${localTimeString(new Date(ms), tz)}:00Z`) - Math.floor(ms / MIN) * MIN;
    let prev = off(Date.UTC(2027, 0, 1));
    for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2028, 0, 1); t += 15 * MIN) {
      const o = off(t);
      if (o !== prev) changes.push(t);
      prev = o;
    }
    changeCache.set(tz, changes);
  }
  const days = new Set<string>(["2027-01-20", "2027-07-14"]);
  for (const c of changes) for (const k of [-1, 0, 1]) days.add(localDateString(new Date(c + k * DAY), tz));
  return [...days].sort();
}

export type LocalCase = { tz: string; dayIndex: number; minute: number; minute2: number };
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const pickDay = (c: LocalCase) => { const days = changeDays(c.tz); return days[c.dayIndex % days.length]; };

// Does this wall-clock time occur on this date in this zone? Brute force over nearby instants.
export function exists(date: string, time: string, tz: string): boolean {
  const base = Date.parse(`${date}T${time}:00Z`);
  for (let o = -15 * 60; o <= 15 * 60; o += 15) {
    const x = new Date(base - o * MIN);
    if (localDateString(x, tz) === date && localTimeString(x, tz) === time) return true;
  }
  return false;
}

export function checkRoundTrip(c: LocalCase) {
  const date = pickDay(c);
  const time = hhmm(c.minute);
  if (!exists(date, time, c.tz)) return "skipped time";
  const u = utcInstantFromLocal(date, time, c.tz);
  expect({ date: localDateString(u, c.tz), time: localTimeString(u, c.tz) }).toEqual({ date, time });
  return "exists";
}

export function checkOrderPreserved(c: LocalCase) {
  const date = pickDay(c);
  const [a, b] = [Math.min(c.minute, c.minute2), Math.max(c.minute, c.minute2)];
  if (a === b || !exists(date, hhmm(a), c.tz) || !exists(date, hhmm(b), c.tz)) return "not comparable";
  expect(utcInstantFromLocal(date, hhmm(a), c.tz).getTime()).toBeLessThan(utcInstantFromLocal(date, hhmm(b), c.tz).getTime());
  return "compared";
}

// Hone documents its convention for a skipped wall-clock time (tests/lib/booking/tz-dst-two-pass.test.ts):
// "it maps one hour before the wall-clock string", i.e. the time is read with the offset in force
// AFTER the change. This checks that convention in every zone, not just Toronto.
export function checkSkippedTimeFollowsConvention(c: LocalCase) {
  const date = pickDay(c);
  const time = hhmm(c.minute);
  if (exists(date, time, c.tz)) return "exists";
  const [y, mo, d] = date.split("-").map(Number);
  const after = wallClockToInstant({ year: y, month: mo, day: d, hour: Math.floor(c.minute / 60), minute: c.minute % 60 }, c.tz)!;
  expect(after.resolution).toBe("gap");
  const naive = Date.parse(`${date}T${time}:00Z`);
  const offsetAfter = Date.parse(`${localDateString(new Date(after.ms), c.tz)}T${localTimeString(new Date(after.ms), c.tz)}:00Z`) - after.ms;
  expect(utcInstantFromLocal(date, time, c.tz).toISOString(), `${c.tz} ${date} ${time}`).toBe(new Date(naive - offsetAfter).toISOString());
  return "skipped time";
}

// The start of a local day, localDayStartUtc(day), is an instant ON that day, and the minute before it
// belongs to the previous day. Finance ranges, reports, the dashboard and upcoming lists start a day this way.
export function checkDayStartIsOnThatDay(c: LocalCase) {
  const date = pickDay(c);
  const start = localDayStartUtc(date, c.tz).getTime();
  expect(localDateString(new Date(start), c.tz), `${c.tz} ${date}`).toBe(date);
  expect(localDateString(new Date(start - MIN), c.tz), `${c.tz} ${date}, minute before`).toBe(addDays(date, -1));
  return exists(date, "00:00", c.tz) ? "midnight exists" : "midnight skipped";
}

// Quiet hours: simulate the 15-minute reminder cron. Each SMS reminder is either sent exactly once,
// inside 8 AM to 9 PM local time and before the appointment, at a tick where the cron's own query
// (scan window and due ranges) would load it, or its skip is logged. Never silently lost.
export type ReminderCase = { tz: string; dayIndex: number; minute: number; kind: "24h" | "2h" };
export function checkReminderNeverSilentlyLost(c: ReminderCase) {
  const date = changeDays(c.tz)[c.dayIndex % changeDays(c.tz).length];
  const [y, mo, d] = date.split("-").map(Number);
  const start = wallClockToInstant({ year: y, month: mo, day: d, hour: Math.floor(c.minute / 60), minute: c.minute % 60 }, c.tz)!.ms;
  let sent: number | null = null;
  let logged = 0;
  const first = Math.floor((start - 40 * HOUR) / (15 * MIN)) * 15 * MIN;
  for (let now = first; now <= start + HOUR && sent === null; now += 15 * MIN) {
    const w = smsReminderScanWindowIso(c.kind, now);
    if (start < Date.parse(w.startIso) || start > Date.parse(w.endIso)) continue;
    const ranges = dueStartRanges(c.kind, c.tz, now, Date.parse(w.startIso), Date.parse(w.endIso))!;
    if (!ranges.some((r) => start >= r.fromMs && start <= r.untilMs)) continue;
    const decision = decideReminderSend(c.kind, start, c.tz, now);
    if (decision.action === "send" && reminderDispatchAllowed(c.kind, start, c.tz, now)) sent = now;
    else if (decision.action === "skip" && decision.log) logged++;
  }
  if (sent !== null) {
    const m = Number(localTimeString(new Date(sent), c.tz).slice(0, 2)) * 60 + Number(localTimeString(new Date(sent), c.tz).slice(3));
    expect(m >= 8 * 60 && m < 21 * 60, `sent at local ${localTimeString(new Date(sent), c.tz)}`).toBe(true);
    expect(sent).toBeLessThan(start);
    return "sent";
  }
  expect(logged, `${c.kind} reminder for ${c.tz} ${date} ${hhmm(c.minute)} neither sent nor logged`).toBe(1);
  return "skip logged";
}
