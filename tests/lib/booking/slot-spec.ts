import { expect } from "vitest";
import { buildDaySlots, type ReservationRow, type DaySlotInput } from "@/lib/booking/slots";
import { localTimeString12h, minutesToHHMM, utcInstantFromLocal } from "@/lib/booking/tz";
import { appointmentLanes, type AppointmentRectangle } from "@/lib/calendar/appointment-lanes";
import { resolvePractitionerDayAvailability } from "@/lib/calendar/day-availability";

// Shared, dependency-free specification for the scheduling properties, driven by scheduling.sweep.test.ts.

export const ZONES = ["UTC", "America/Toronto", "America/Vancouver", "Europe/London", "Australia/Sydney", "America/Santiago", "Australia/Lord_Howe"] as const;
// Ordinary days plus each zone's 2027 DST change days (spring and fall).
export const DATES = ["2027-06-15", "2027-01-20", "2027-03-14", "2027-11-07", "2027-03-28", "2027-10-31", "2027-04-04", "2027-10-03", "2027-09-05"] as const;
export const DURATIONS = [15, 30, 45, 60, 90] as const;
export const BUFFERS = [0, 5, 10, 15, 30] as const;

export type ResSpec = { offsetMin: number; lengthMin: number; appointment: boolean };
export type SlotCase = {
  tz: string; date: string; openHalfHours: number; lengthHalfHours: number;
  duration: number; buffer: number; pack: boolean; reservations: ResSpec[]; exclude: number;
};

const MIN = 60_000;

export function slotInput(c: SlotCase): DaySlotInput & { openMs: number; closeMs: number } {
  const openMin = c.openHalfHours * 30;
  const closeMin = Math.min(openMin + c.lengthHalfHours * 30, 23 * 60 + 59);
  const openTime = minutesToHHMM(openMin);
  const closeTime = minutesToHHMM(closeMin);
  const openMs = utcInstantFromLocal(c.date, openTime, c.tz).getTime();
  const closeMs = utcInstantFromLocal(c.date, closeTime, c.tz).getTime();
  // Reservations are placed relative to opening time, from an hour before it, so some cross the
  // opening edge (and, when the studio opens at midnight, cross midnight from the previous day).
  const reservations: ReservationRow[] = c.reservations.map((r, i) => {
    const start = openMs - 60 * MIN + r.offsetMin * MIN;
    return { starts_at: new Date(start).toISOString(), ends_at: new Date(start + r.lengthMin * MIN).toISOString(), source_kind: r.appointment ? "appointment" : "timed_block", source_id: `r${i}` };
  });
  return {
    dateStr: c.date, tz: c.tz, duration: c.duration, buffer: c.buffer, openTime, closeTime, reservations,
    options: c.pack ? { packAgainstClosingEdge: true } : undefined, openMs, closeMs,
  };
}

// The booking rule written independently of slots.ts: a new appointment [s, s + d) plus its trailing
// buffer must not touch an existing reservation; an existing APPOINTMENT also keeps its own trailing
// buffer, while a timed block has none.
export function offerable(input: ReturnType<typeof slotInput>, reservations: ReadonlyArray<ReservationRow>, s: number): boolean {
  const d = input.duration * MIN;
  const b = input.buffer * MIN;
  if (s < input.openMs || s + d > input.closeMs) return false;
  return reservations.every((r) => {
    const rs = Date.parse(r.starts_at);
    const re = Date.parse(r.ends_at) + (r.source_kind === "appointment" ? b : 0);
    return s + d + b <= rs || s >= re;
  });
}

export function checkSlotsSafeAndWellFormed(c: SlotCase) {
  const input = slotInput(c);
  const slots = buildDaySlots(input);
  const starts = slots.map((s) => Date.parse(s.start));
  expect([...starts].sort((a, b) => a - b)).toEqual(starts);
  expect(new Set(starts).size).toBe(starts.length);
  for (const s of slots) {
    const start = Date.parse(s.start);
    expect(offerable(input, input.reservations, start), `unsafe slot ${s.start}`).toBe(true);
    expect(Date.parse(s.end) - start).toBe(input.duration * MIN);
    expect(s.startLabel).toBe(localTimeString12h(new Date(start), input.tz));
  }
  return slots.length;
}

// Every stretch of free time where an appointment fits (checked on a 5-minute grid) offers at least
// one slot, so no bookable time silently disappears.
export function checkNoFreeStretchHidden(c: SlotCase) {
  const input = slotInput(c);
  const offered = buildDaySlots(input).map((s) => Date.parse(s.start));
  let runStart: number | null = null;
  const runs: Array<[number, number]> = [];
  for (let s = input.openMs; s <= input.closeMs; s += 5 * MIN) {
    if (offerable(input, input.reservations, s)) runStart ??= s;
    else if (runStart !== null) { runs.push([runStart, s - 5 * MIN]); runStart = null; }
  }
  if (runStart !== null) runs.push([runStart, input.closeMs]);
  for (const [a, b] of runs) {
    expect(offered.some((o) => o >= a && o <= b), `free from ${new Date(a).toISOString()} to ${new Date(b).toISOString()} but no slot offered`).toBe(true);
  }
  return runs.length;
}

// Rescheduling: excluding an appointment's own reservation is exactly the day without it.
export function checkRescheduleExclusion(c: SlotCase) {
  const input = slotInput(c);
  if (input.reservations.length === 0) return false;
  const target = input.reservations[c.exclude % input.reservations.length];
  if (target.source_kind !== "appointment") return false;
  const excluded = buildDaySlots({ ...input, excludeReservation: { sourceKind: "appointment", sourceId: target.source_id! } });
  const without = buildDaySlots({ ...input, reservations: input.reservations.filter((r) => r !== target) });
  expect(excluded).toEqual(without);
  return true;
}

export type LaneCase = Array<{ top: number; height: number }>;
export function checkLanes(c: LaneCase) {
  const rects: AppointmentRectangle[] = c.map((r, i) => ({ id: `a${String(i).padStart(2, "0")}`, ...r }));
  const lanes = appointmentLanes(rects);
  expect(lanes.size).toBe(rects.length);
  const overlaps = (a: AppointmentRectangle, b: AppointmentRectangle) => a.top < b.top + b.height && b.top < a.top + a.height;
  let clashes = 0;
  for (const a of rects) {
    const la = lanes.get(a.id)!;
    expect(la.column).toBeGreaterThanOrEqual(0);
    expect(la.column).toBeLessThan(la.columns);
    for (const b of rects) {
      if (a === b || !overlaps(a, b)) continue;
      clashes++;
      const lb = lanes.get(b.id)!;
      expect(la.column, `${a.id} and ${b.id} overlap but share column`).not.toBe(lb.column);
      expect(la.columns).toBe(lb.columns);
    }
  }
  return clashes;
}

// Practitioner availability: personal override, then studio override, then personal weekly hours,
// then studio weekly hours, then closed.
export type HoursRow = { practitioner: "studio" | "p1" | "p2"; kind: "default" | "override"; open: boolean; openHour: number; len: number };
export function checkAvailabilityPrecedence(rows: HoursRow[], capacityEnabled: boolean) {
  const date = "2027-06-15";
  const dow = 2;
  const id = (p: HoursRow["practitioner"]) => (p === "studio" ? null : p);
  const seen = new Set<string>();
  const unique = rows.filter((r) => { const k = `${r.practitioner}|${r.kind}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const win = (r: HoursRow) => ({ is_open: r.open, open_time: r.open ? `${String(r.openHour).padStart(2, "0")}:00:00` : null, close_time: r.open ? `${String(r.openHour + r.len).padStart(2, "0")}:00:00` : null });
  const defaults = unique.filter((r) => r.kind === "default").map((r, i) => ({ id: `d${i}`, studio_id: "s", day_of_week: dow, practitioner_id: id(r.practitioner), ...win(r) }));
  const overrides = unique.filter((r) => r.kind === "override").map((r, i) => ({ id: `o${i}`, studio_id: "s", effective_date: date, note: null, practitioner_id: id(r.practitioner), ...win(r) }));
  const got = resolvePractitionerDayAvailability({ date, dayOfWeek: dow, defaults: defaults as never, overrides: overrides as never, practitionerId: "p1", capacityEnabled });
  const scope = capacityEnabled ? "p1" : "studio";
  const order: Array<[HoursRow["practitioner"], HoursRow["kind"]]> = capacityEnabled
    ? [["p1", "override"], ["studio", "override"], ["p1", "default"], ["studio", "default"]]
    : [["studio", "override"], ["studio", "default"]];
  const pick = order.map(([p, k]) => unique.find((r) => r.practitioner === p && r.kind === k)).find(Boolean);
  if (!pick) {
    expect(got.availability).toBeNull();
    expect(got.closedDay).toBe(true);
    return `${scope}:none`;
  }
  const w = win(pick);
  expect(got.availability).toEqual({ isOpen: w.is_open, openTime: w.open_time?.slice(0, 5) ?? null, closeTime: w.close_time?.slice(0, 5) ?? null });
  expect(got.closedDay).toBe(!w.is_open);
  return `${scope}:${pick.practitioner}-${pick.kind}`;
}
