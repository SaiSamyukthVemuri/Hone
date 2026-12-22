import { addDays, localDateString, localDayOfWeek, utcInstantFromLocal } from "@/lib/booking/tz";

export const BOOKING_PATHS = ["online_new", "portal_return", "studio_booked", "waitlist_invited"] as const;
export type BookingPath = (typeof BOOKING_PATHS)[number];

export const INTAKE_STATES = ["none", "unfinished", "finished"] as const;
export type IntakeState = (typeof INTAKE_STATES)[number];

export const PATH_LABEL: Record<BookingPath, string> = {
  online_new: "New client books online",
  portal_return: "Returning client books in the portal",
  studio_booked: "You book the visit",
  waitlist_invited: "Client invited from the waitlist",
};

export const INTAKE_LABEL: Record<IntakeState, string> = {
  none: "Never started",
  unfinished: "Started, not finished",
  finished: "Finished",
};

export type JourneyChoices = {
  serviceId: string;
  path: BookingPath;
  date: string;
  time: string;
  intake: IntakeState;
  agreedToTexts: boolean;
};

export function asksIntake(path: BookingPath): boolean {
  return path === "portal_return" || path === "studio_booked";
}

const DEFAULT_TIME = "10:00";
const FURTHEST_DAYS = 366;

function defaultDate(today: string, tz: string): string {
  let date = addDays(today, 7);
  while ([0, 6].includes(localDayOfWeek(utcInstantFromLocal(date, "12:00", tz), tz))) date = addDays(date, 1);
  return date;
}

export function dateBounds(nowMs: number, tz: string): { min: string; max: string } {
  const min = localDateString(new Date(nowMs), tz);
  return { min, max: addDays(min, FURTHEST_DAYS) };
}

type RawParams = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const pick = <T extends string>(v: string | undefined, all: readonly T[], fallback: T): T => all.find((x) => x === v) ?? fallback;

function validDate(value: string | undefined, bounds: { min: string; max: string }): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < bounds.min || value > bounds.max) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function readChoices(raw: RawParams, serviceIds: readonly string[], nowMs: number, tz: string): JourneyChoices | null {
  if (serviceIds.length === 0) return null;
  const bounds = dateBounds(nowMs, tz);
  const date = one(raw.date);
  const time = one(raw.time);
  return {
    serviceId: pick(one(raw.service), serviceIds, serviceIds[0]!),
    path: pick(one(raw.how), BOOKING_PATHS, "studio_booked"),
    date: validDate(date, bounds) ? date : defaultDate(bounds.min, tz),
    time: time && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : DEFAULT_TIME,
    intake: pick(one(raw.intake), INTAKE_STATES, "none"),
    agreedToTexts: one(raw.texts) !== "no",
  };
}

export function choicesQuery(c: JourneyChoices): string {
  return new URLSearchParams({
    service: c.serviceId,
    how: c.path,
    date: c.date,
    time: c.time,
    ...(asksIntake(c.path) ? { intake: c.intake } : {}),
    texts: c.agreedToTexts ? "yes" : "no",
  }).toString();
}
