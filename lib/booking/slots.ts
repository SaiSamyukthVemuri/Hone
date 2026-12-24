import { practitionerHoursOn } from "./practitioner-hours";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  localMinutesSinceMidnight,
  localTimeString12h,
  minutesToHHMM,
  utcInstantFromLocal,
} from "./tz";
import {
  getStudioWideDaySafe,
  getStudioWideOverrideDaySafe,
} from "./studio-wide-availability";

export type Slot = {
  start: string;
  end: string;
  startLabel: string;
};

export function filterFutureSlots(
  slots: ReadonlyArray<Slot>,
  now: Date = new Date(),
): Slot[] {
  return slots.filter((s) => isFutureStart(new Date(s.start).getTime(), now));
}

export function isFutureStart(startMs: number, now: Date = new Date()): boolean {
  return startMs > now.getTime();
}

export type StartRefusal =
  | { kind: "studio_closed" }
  | { kind: "no_working_hours" }
  | { kind: "before_opening"; openTime: string }
  | { kind: "past_closing"; closeTime: string }
  | {
      kind: "busy";
      cause: "overlap" | "clear_time_after" | "clear_time_before";
      sourceKind: string | undefined;
      start: number;
      end: number;
      clearFrom: number;
    }
  | { kind: "short_gap_before_closing"; closingStart: number }
  | { kind: "start_not_offered"; openTime: string };

export type DayEvaluation = {
  slots: Slot[];
  refusalsAt: (startMs: number) => StartRefusal[];
};

function closedDay(kind: "studio_closed" | "no_working_hours"): DayEvaluation {
  return { slots: [], refusalsAt: () => [{ kind }] };
}

type StudioRow = {
  id: string;
  timezone: string;
  default_appointment_duration_minutes: number;
  buffer_minutes: number;
  practitioner_capacity_enabled?: boolean;
  practitioner_hours_enabled?: boolean;
};

export type DefaultRow = {
  day_of_week: number;
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
};

export type OverrideRow = {
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
};

export type ReservationRow = {
  starts_at: string;
  ends_at: string;
  source_kind?: string;
  source_id?: string;
};

export type ReservationExclusion = {
  sourceKind: "appointment";
  sourceId: string;
};

type BlockoutRow = {
  starts_on: string;
  ends_on: string;
};

const FALLBACK_GRANULARITY_MINUTES = 60;

export type SlotPackingOptions = {
  packAgainstClosingEdge?: boolean;
};

export const INTERNAL_SLOT_PACKING: SlotPackingOptions = Object.freeze({
  packAgainstClosingEdge: true,
});

function trimTime(t: string | null): string | null {
  if (!t) return null;
  return t.slice(0, 5);
}

export type AvailabilityWindowRow = Pick<
  DefaultRow,
  "is_open" | "open_time" | "close_time"
>;

export type DayWindow = {
  isOpen: boolean;
  openTime: string | null;
  closeTime: string | null;
};

export function pickDayWindow(
  override: AvailabilityWindowRow | null | undefined,
  def: AvailabilityWindowRow | null | undefined,
): DayWindow {
  const row = override ?? def ?? null;
  if (!row) return { isOpen: false, openTime: null, closeTime: null };
  return {
    isOpen: row.is_open,
    openTime: trimTime(row.open_time),
    closeTime: trimTime(row.close_time),
  };
}

export type ProtectedInterval = {
  start: number;
  end: number;
  busyEnd: number;
  sourceKind: string | undefined;
};

export function protectedIntervals(
  reservations: ReadonlyArray<ReservationRow>,
  bufferMinutes: number,
  excludeReservation?: ReservationExclusion,
): ProtectedInterval[] {
  const bufferMs = Math.max(0, bufferMinutes) * 60_000;
  return reservations
    .filter(
      (r) =>
        !(
          excludeReservation !== undefined &&
          r.source_kind === excludeReservation.sourceKind &&
          r.source_id === excludeReservation.sourceId
        ),
    )
    .map((r) => {
      const start = new Date(r.starts_at).getTime();
      const actualEnd = new Date(r.ends_at).getTime();
      const protectedEnd =
        r.source_kind === "appointment" ? actualEnd + bufferMs : actualEnd;
      return { start, end: protectedEnd, busyEnd: actualEnd, sourceKind: r.source_kind };
    });
}

export function reservationWindowStartUtc(
  windowStartUtc: Date,
  bufferMinutes: number,
): Date {
  return new Date(
    windowStartUtc.getTime() - Math.max(0, bufferMinutes) * 60_000,
  );
}

export async function getAvailableSlots(
  ...args: Parameters<typeof evaluateAvailableSlots>
): Promise<Slot[]> {
  return (await evaluateAvailableSlots(...args)).slots;
}

export async function evaluateAvailableSlots(
  supabase: SupabaseClient,
  studio: StudioRow,
  dateStr: string,
  serviceDurationMinutes?: number,
  excludeReservation?: ReservationExclusion,
  practitionerId?: string | null,
  options?: SlotPackingOptions,
): Promise<DayEvaluation> {
  const tz = studio.timezone;
  const hoursOn =
    practitionerHoursOn(studio) &&
    practitionerId !== undefined &&
    practitionerId !== null;
  const capacityOn =
    studio.practitioner_capacity_enabled === true &&
    practitionerId !== undefined &&
    practitionerId !== null;
  const dow = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  const buffer = Math.max(0, studio.buffer_minutes ?? 0);
  const duration =
    serviceDurationMinutes ?? studio.default_appointment_duration_minutes ?? 60;

  const { data: blockouts, error: blockoutsError } = await supabase
    .from("studio_blockouts")
    .select("starts_on, ends_on")
    .eq("studio_id", studio.id)
    .lte("starts_on", dateStr)
    .gte("ends_on", dateStr);
  if (blockoutsError) throw new Error("availability_read_failed:blockouts");
  if (blockouts && (blockouts as BlockoutRow[]).length > 0) {
    return closedDay("studio_closed");
  }

  let window: DayWindow = { isOpen: false, openTime: null, closeTime: null };
  const applyWindow = (row: AvailabilityWindowRow) => {
    window = pickDayWindow(row, null);
  };
  const readWindow = async (
    request: PromiseLike<{ data: unknown; error: unknown }>,
  ): Promise<AvailabilityWindowRow | null> => {
    const { data, error } = await request;
    if (error) throw new Error("availability_read_failed:window");
    return data as AvailabilityWindowRow | null;
  };

  if (hoursOn) {
    const pOverride = await readWindow(
      supabase
        .from("studio_availability_overrides")
        .select("is_open, open_time, close_time")
        .eq("studio_id", studio.id)
        .eq("effective_date", dateStr)
        .eq("practitioner_id", practitionerId)
        .maybeSingle()
    );
    const override =
      pOverride ??
      (await readWindow(
        supabase
          .from("studio_availability_overrides")
          .select("is_open, open_time, close_time")
          .eq("studio_id", studio.id)
          .eq("effective_date", dateStr)
          .is("practitioner_id", null)
          .maybeSingle()
      ));
    if (override) {
      applyWindow(override);
    } else {
      const pDefault = await readWindow(
        supabase
          .from("studio_availability_default")
          .select("is_open, open_time, close_time")
          .eq("studio_id", studio.id)
          .eq("day_of_week", dow)
          .eq("practitioner_id", practitionerId)
          .maybeSingle()
      );
      const def =
        pDefault ??
        (await readWindow(
          supabase
            .from("studio_availability_default")
            .select("is_open, open_time, close_time")
            .eq("studio_id", studio.id)
            .eq("day_of_week", dow)
            .is("practitioner_id", null)
            .maybeSingle()
        ));
      if (def) applyWindow(def);
    }
  } else {
    const override = await getStudioWideOverrideDaySafe(supabase, studio.id, dateStr);
    if (override) {
      applyWindow(override);
    } else {
      const def = await getStudioWideDaySafe(supabase, studio.id, dow);
      if (def) applyWindow(def);
    }
  }

  const { isOpen, openTime, closeTime } = window;
  if (!isOpen || !openTime || !closeTime) return closedDay("no_working_hours");

  const windowStartUtc = utcInstantFromLocal(dateStr, "00:00", tz);
  const windowEndUtc = new Date(windowStartUtc.getTime() + 36 * 3600 * 1000);
  const reservationBase = supabase
    .from("studio_calendar_reservations")
    .select("starts_at, ends_at, source_kind, source_id")
    .lt("starts_at", windowEndUtc.toISOString())
    .gt(
      "ends_at",
      reservationWindowStartUtc(windowStartUtc, buffer).toISOString(),
    );
  const { data: reservations, error: reservationsError } = await (capacityOn
    ? reservationBase.eq("resource_key", practitionerId)
    : reservationBase.eq("studio_id", studio.id));
  if (reservationsError) throw new Error("availability_read_failed:reservations");

  return evaluateDaySlots({
    dateStr,
    tz,
    duration,
    buffer,
    openTime,
    closeTime,
    reservations: (reservations ?? []) as ReservationRow[],
    excludeReservation,
    options,
  });
}

export type DaySlotInput = {
  dateStr: string;
  tz: string;
  duration: number;
  buffer: number;
  openTime: string;
  closeTime: string;
  reservations: ReadonlyArray<ReservationRow>;
  excludeReservation?: ReservationExclusion;
  options?: SlotPackingOptions;
};

export function buildDaySlots(input: DaySlotInput): Slot[] {
  return evaluateDaySlots(input).slots;
}

export function evaluateDaySlots({
  dateStr,
  tz,
  duration,
  buffer,
  openTime,
  closeTime,
  reservations,
  excludeReservation,
  options,
}: DaySlotInput): DayEvaluation {
  const durationMs = duration * 60_000;
  const bufferMs = buffer * 60_000;

  const conflicts = protectedIntervals(
    reservations,
    buffer,
    excludeReservation,
  );

  const openMin = localMinutesSinceMidnight(openTime);
  const closeMin = localMinutesSinceMidnight(closeTime);

  const openStartMs = utcInstantFromLocal(dateStr, openTime, tz).getTime();
  const closeMs = utcInstantFromLocal(dateStr, closeTime, tz).getTime();

  const candidateMs = new Set<number>();
  const preciseMs = new Set<number>();

  for (let m = openMin; m + duration <= closeMin; m += FALLBACK_GRANULARITY_MINUTES) {
    const ms = utcInstantFromLocal(dateStr, minutesToHHMM(m), tz).getTime();
    candidateMs.add(ms);
    if (m === openMin) preciseMs.add(ms);
  }

  for (const c of conflicts) {
    candidateMs.add(c.end);
    preciseMs.add(c.end);
    candidateMs.add(c.start - durationMs - bufferMs);
    preciseMs.add(c.start - durationMs - bufferMs);
  }

  const closingAnchorMs = closeMs - durationMs;
  const closingAnchorIsNew = !candidateMs.has(closingAnchorMs);
  if (options?.packAgainstClosingEdge === true) {
    candidateMs.add(closingAnchorMs);
    preciseMs.add(closingAnchorMs);
  }

  const ruleRefusals = (startMs: number): StartRefusal[] => {
    const refusals: StartRefusal[] = [];
    if (startMs < openStartMs) refusals.push({ kind: "before_opening", openTime });
    if (startMs + durationMs > closeMs) refusals.push({ kind: "past_closing", closeTime });
    const protectedEndMs = startMs + durationMs + bufferMs;
    for (const c of conflicts) {
      if (!(startMs < c.end && protectedEndMs > c.start)) continue;
      refusals.push({
        kind: "busy",
        cause: startMs >= c.busyEnd ? "clear_time_after"
          : startMs + durationMs <= c.start ? "clear_time_before" : "overlap",
        sourceKind: c.sourceKind,
        start: c.start,
        end: c.busyEnd,
        clearFrom: c.end,
      });
    }
    return refusals;
  };
  const isOfferable = (startMs: number): boolean => ruleRefusals(startMs).length === 0;

  const dominanceActive =
    options?.packAgainstClosingEdge === true &&
    closingAnchorIsNew &&
    isOfferable(closingAnchorMs);

  let suppressedMs: number | null = null;
  if (dominanceActive) {
    for (const ms of candidateMs) {
      if (ms >= closingAnchorMs) continue;
      if (preciseMs.has(ms)) continue;
      if (closeMs - (ms + durationMs) >= durationMs) continue;
      if (!isOfferable(ms)) continue;
      if (suppressedMs === null || ms > suppressedMs) suppressedMs = ms;
    }
  }

  const slots: Slot[] = [];
  for (const slotStartMs of [...candidateMs].sort((a, b) => a - b)) {
    if (!isOfferable(slotStartMs)) continue;

    if (dominanceActive && slotStartMs === suppressedMs) continue;

    const slotStart = new Date(slotStartMs);
    slots.push({
      start: slotStart.toISOString(),
      end: new Date(slotStartMs + durationMs).toISOString(),
      startLabel: localTimeString12h(slotStart, tz),
    });
  }

  const offeredMs = new Set(slots.map((slot) => Date.parse(slot.start)));
  return {
    slots,
    refusalsAt: (startMs) => {
      if (offeredMs.has(startMs)) return [];
      const refusals = ruleRefusals(startMs);
      if (refusals.length > 0) return refusals;
      return startMs === suppressedMs
        ? [{ kind: "short_gap_before_closing", closingStart: closingAnchorMs }]
        : [{ kind: "start_not_offered", openTime }];
    },
  };
}
