import type { Studio } from "@/lib/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getStudioBySlug } from "@/lib/booking/queries";
import {
  buildDaySlots,
  filterFutureSlots,
  pickDayWindow,
  protectedIntervals,
  reservationWindowStartUtc,
  type ReservationExclusion,
  type SlotPackingOptions,
  type ReservationRow,
  type Slot,
} from "@/lib/booking/slots";
import { isPubliclyBookable } from "@/lib/booking/readiness";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { fetchAllRows } from "@/lib/export/paginate";
import { startAvailabilityRange } from "@/lib/booking/practitioner-availability";

export type PublicSlotRangeResult =
  | {
      ok: true;
      slots: Slot[];
      scanned: string[];
      skippedOutsideHorizon: string[];
    }
  | {
      ok: false;
      error: string;
      reason?: "no_open_days";
    };

function weekdayOfLocalDate(dateStr: string): number {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay();
}

export async function fetchPublicSlotsForDates(params: {
  slug: string;
  serviceId: string;
  dates: readonly string[];
}): Promise<PublicSlotRangeResult> {
  const studio = await getStudioBySlug(params.slug);
  if (!studio) return { ok: false, error: "Studio not found." };
  return readSlotsForDates(studio, params, "public");
}

export type SlotStudio = Pick<Studio, "id" | "timezone" | "public_booking_horizon_months" | "buffer_minutes">;

// Security: only pass a studio resolved by the server. The service and schedule stay scoped to it.
export async function fetchStudioSlotsForDates(
  studio: SlotStudio,
  params: { serviceId: string; dates: readonly string[] },
): Promise<PublicSlotRangeResult> {
  return readSlotsForDates(studio, params, "owner");
}

async function readSlotsForDates(
  studio: SlotStudio,
  params: { serviceId: string; dates: readonly string[] },
  source: "public" | "owner",
): Promise<PublicSlotRangeResult> {
  const admin = createAdminClient();
  const tz = studio.timezone;
  const serviceQuery = () => admin
    .from("services")
    .select("default_duration_minutes")
    .eq("id", params.serviceId)
    .eq("studio_id", studio.id)
    .eq("active", true)
    .maybeSingle();
  const countActive = () => admin
    .from("services")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studio.id)
    .eq("active", true);

  // Security: only the verified owner's estimate starts the service read early.
  const [earlyService, count, availabilityRes] = await Promise.all([
    source === "owner" ? serviceQuery() : null,
    source === "public" ? countActive() : null,
    admin
      .from("studio_availability_default")
      .select("is_open,open_time,close_time")
      .eq("studio_id", studio.id),
  ]);
  if (earlyService?.error || availabilityRes.error) {
    return { ok: false, error: "Availability could not be read." };
  }
  // Constraint: An active match proves the >= 1 threshold. A missing service proves nothing about other services.
  const servicesRes = count ?? (earlyService?.data ? { count: 1, error: null } : await countActive());
  if (servicesRes.error) {
    return { ok: false, error: "Availability could not be read." };
  }
  const openAvailabilityDaysCount = (
    (availabilityRes.data ?? []) as Array<{
      is_open: boolean | null;
      open_time: string | null;
      close_time: string | null;
    }>
  ).filter(
    (d) =>
      d.is_open === true &&
      typeof d.open_time === "string" &&
      typeof d.close_time === "string",
  ).length;
  if (
    !isPubliclyBookable({
      activeServicesCount: servicesRes.count ?? 0,
      openAvailabilityDaysCount,
    })
  ) {
    return {
      ok: false,
      error: "This studio is not accepting bookings online.",
      ...((servicesRes.count ?? 0) >= 1 && openAvailabilityDaysCount === 0 ? { reason: "no_open_days" as const } : {}),
    };
  }

  const { data: service, error: serviceError } = earlyService ?? await serviceQuery();
  if (serviceError) return { ok: false, error: "Availability could not be read." };
  if (!service) return { ok: false, error: "Service not found." };

  const grouped = await loadPublicSlotsByDate(
    admin,
    {
      studioId: studio.id,
      timezone: tz,
      publicBookingHorizonMonths: studio.public_booking_horizon_months,
      bufferMinutes: studio.buffer_minutes,
      serviceDurationMinutes: service.default_duration_minutes as number,
    },
    params.dates,
  );
  if (!grouped.ok) return grouped;

  return {
    ok: true,
    slots: grouped.byDate.flatMap((d) => d.slots),
    scanned: grouped.scanned,
    skippedOutsideHorizon: grouped.skippedOutsideHorizon,
  };
}

export type PublicRangeContext = {
  studioId: string;
  timezone: string;
  publicBookingHorizonMonths: number | null;
  bufferMinutes: number | null;
  serviceDurationMinutes: number;
  practitionerCapacityEnabled?: boolean;
  practitionerId?: string | null;
  // Constraint: capacity on with no practitioner unions the service's eligible practitioners.
  anyAvailableServiceId?: string | null;
  excludeReservation?: ReservationExclusion;
};

export type PublicSlotsByDateResult =
  | {
      ok: true;
      byDate: Array<{ date: string; slots: Slot[] }>;
      scanned: string[];
      skippedOutsideHorizon: string[];
    }
  | { ok: false; error: string };

export async function loadPublicSlotsByDate(
  admin: ReturnType<typeof createAdminClient>,
  ctx: PublicRangeContext,
  dates: readonly string[],
  now: Date = new Date(),
  opts: {
    stopAfterFirstMatch?: boolean;
    blockingHolds?: readonly ReservationRow[];
  } = {},
): Promise<PublicSlotsByDateResult> {
  const tz = ctx.timezone;

  const horizon = horizonRangeInStudioTz(tz, ctx.publicBookingHorizonMonths);
  const scanned: string[] = [];
  const skippedOutsideHorizon: string[] = [];
  for (const d of dates) {
    if (d < horizon.minDateStr || d > horizon.maxDateStr) skippedOutsideHorizon.push(d);
    else scanned.push(d);
  }
  if (scanned.length === 0) {
    return { ok: true, byDate: [], scanned, skippedOutsideHorizon };
  }

  const sorted = [...scanned].sort();
  const grouped = await loadSlotsForAuthorizedDates(admin, ctx, sorted, now, opts);
  if (!grouped.ok) return grouped;
  return { ...grouped, scanned: sorted, skippedOutsideHorizon };
}

type SlotRangeOpts = { stopAfterFirstMatch?: boolean; packing?: SlotPackingOptions; blockingHolds?: readonly ReservationRow[] };
type SlotsByDate = { ok: true; byDate: { date: string; slots: Slot[] }[] } | { ok: false; error: string };

// Constraint: same candidates as resolve_public_any_available_practitioner (0222).
export async function anyAvailablePractitionerIds(
  supabase: SupabaseClient,
  studioId: string,
  serviceId: string,
): Promise<string[] | null> {
  const [practitionersRes, mappedRes] = await Promise.all([
    supabase
      .from("practitioners")
      .select("id")
      .eq("studio_id", studioId)
      .eq("active", true)
      .in("role", ["owner", "practitioner"])
      .order("id", { ascending: true }),
    supabase.from("service_practitioners").select("practitioner_id").eq("service_id", serviceId),
  ]);
  if (practitionersRes.error || mappedRes.error) return null;
  const ids = ((practitionersRes.data ?? []) as Array<{ id: string }>).map((p) => p.id);
  const mapped = new Set(((mappedRes.data ?? []) as Array<{ practitioner_id: string }>).map((m) => m.practitioner_id));
  return mapped.size === 0 ? ids : ids.filter((id) => mapped.has(id));
}

// Constraint: 0470 holds resolve Any available per practitioner only when capacity booking is on.
export function anyAvailableUnionServiceId(
  studio: { practitioner_capacity_enabled?: boolean | null; practitioner_capacity_booking_enabled?: boolean | null },
  serviceId: string,
): string | null {
  return studio.practitioner_capacity_enabled === true && studio.practitioner_capacity_booking_enabled === true
    ? serviceId
    : null;
}

export async function loadSlotsForAuthorizedDates(
  supabase: SupabaseClient,
  ctx: Omit<PublicRangeContext, "publicBookingHorizonMonths">,
  sorted: readonly string[],
  now: Date,
  opts: SlotRangeOpts = {},
): Promise<SlotsByDate> {
  if (sorted.length === 0) return { ok: true, byDate: [] };
  const anyAvailable =
    ctx.practitionerCapacityEnabled === true && ctx.practitionerId == null && ctx.anyAvailableServiceId != null;
  const ids = anyAvailable
    ? await anyAvailablePractitionerIds(supabase, ctx.studioId, ctx.anyAvailableServiceId!)
    : undefined;
  if (ids === null) return { ok: false, error: "Availability could not be read." };
  if (ids?.length === 0) return { ok: true, byDate: [] };

  const shared = startRangeReads(supabase, ctx, sorted);
  if (!ids) return loadScopeSlots(supabase, ctx, sorted, now, opts, shared);
  const perPractitioner = await Promise.all(
    ids.map((practitionerId) =>
      loadScopeSlots(supabase, { ...ctx, practitionerId }, sorted, now, { ...opts, stopAfterFirstMatch: false }, shared),
    ),
  );
  const merged = new Map<string, Map<string, Slot>>();
  for (const result of perPractitioner) {
    if (!result.ok) return result;
    for (const day of result.byDate) {
      const slots = merged.get(day.date) ?? new Map<string, Slot>();
      for (const slot of day.slots) slots.set(`${slot.start}|${slot.end}`, slot);
      merged.set(day.date, slots);
    }
  }
  const byDate: Array<{ date: string; slots: Slot[] }> = [];
  for (const date of sorted) {
    const slots = merged.get(date);
    if (!slots || slots.size === 0) continue;
    byDate.push({ date, slots: [...slots.values()].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)) });
    if (opts.stopAfterFirstMatch) break;
  }
  return { ok: true, byDate };
}

function startRangeReads(
  supabase: SupabaseClient,
  ctx: Omit<PublicRangeContext, "publicBookingHorizonMonths">,
  sorted: readonly string[],
) {
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const rangeStart = utcInstantFromLocal(first, "00:00", ctx.timezone);
  const rangeEnd = utcInstantFromLocal(last, "00:00", ctx.timezone);
  const after = reservationWindowStartUtc(rangeStart, ctx.bufferMinutes ?? 0).toISOString();
  const before = new Date(rangeEnd.getTime() + 36 * 3600 * 1000).toISOString();

  const blockoutsPromise = Promise.resolve(
    supabase
      .from("studio_blockouts")
      .select("starts_on, ends_on")
      .eq("studio_id", ctx.studioId)
      .lte("starts_on", last)
      .gte("ends_on", first),
  );
  const hours = startAvailabilityRange(supabase, ctx.studioId, first, last);
  return { after, before, blockoutsPromise, hours };
}

async function loadScopeSlots(
  supabase: SupabaseClient,
  ctx: Omit<PublicRangeContext, "publicBookingHorizonMonths">,
  sorted: readonly string[],
  now: Date,
  opts: SlotRangeOpts,
  shared: ReturnType<typeof startRangeReads>,
): Promise<SlotsByDate> {
  const tz = ctx.timezone;
  const capacityOn = ctx.practitionerCapacityEnabled === true && ctx.practitionerId != null;
  const hours = capacityOn ? shared.hours.forPractitioner(ctx.practitionerId!) : shared.hours.studio;
  const reads = await Promise.all([
    hours,
    shared.blockoutsPromise,
    fetchAllRows<ReservationRow>((from, to) => {
      const query = supabase
        .from("studio_calendar_reservations")
        .select("starts_at, ends_at, source_kind, source_id")
        .eq("studio_id", ctx.studioId)
        .lt("starts_at", shared.before)
        .gt("ends_at", shared.after);
      return (capacityOn ? query.eq("resource_key", ctx.practitionerId) : query)
        .order("starts_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);
    }),
  ]).catch(() => null);
  if (!reads) return { ok: false, error: "Availability could not be read." };
  const [schedule, blockoutRes, reservationRes] = reads;
  if (blockoutRes.error || reservationRes.error) {
    return { ok: false, error: "Availability could not be read." };
  }
  const { week: defaults, overrides } = schedule;

  const blockouts = (blockoutRes.data ?? []) as Array<{
    starts_on: string;
    ends_on: string;
  }>;
  const reservations = (reservationRes.data ?? []).map((row) => ({
    row,
    start: Date.parse(row.starts_at),
    end: Date.parse(row.ends_at),
  }));
  const holds = protectedIntervals(opts.blockingHolds ?? [], 0);

  const overrideByDate = new Map(overrides.map((o) => [o.effective_date, o]));
  const defaultByDow = new Map(defaults.map((d) => [d.day_of_week, d]));

  const duration = ctx.serviceDurationMinutes;
  const buffer = Math.max(0, ctx.bufferMinutes ?? 0);
  const bufferMs = buffer * 60_000;

  const byDate: Array<{ date: string; slots: Slot[] }> = [];
  for (const dateStr of sorted) {
    if (blockouts.some((b) => b.starts_on <= dateStr && b.ends_on >= dateStr)) continue;

    const { isOpen, openTime, closeTime } = pickDayWindow(
      overrideByDate.get(dateStr),
      defaultByDow.get(weekdayOfLocalDate(dateStr)),
    );
    if (!isOpen || !openTime || !closeTime) continue;

    const dayStart = utcInstantFromLocal(dateStr, "00:00", tz).getTime();
    const dayEnd = dayStart + 36 * 3600 * 1000;
    const dayReservationStart = reservationWindowStartUtc(
      new Date(dayStart),
      buffer,
    ).getTime();
    const dayReservations: ReservationRow[] = [];
    for (const { row, start, end } of reservations) {
      if (start < dayEnd && end > dayReservationStart) dayReservations.push(row);
    }

    const futureSlots = filterFutureSlots(
      buildDaySlots({
        dateStr,
        tz,
        duration,
        buffer,
        openTime,
        closeTime,
        reservations: dayReservations,
        excludeReservation: ctx.excludeReservation,
        options: opts.packing,
      }),
      now,
    );
    // Constraint: Hold ends already include the studio buffer, and each candidate needs its own.
    const daySlots = holds.length === 0 ? futureSlots : futureSlots.filter((slot) => {
      const start = Date.parse(slot.start);
      const end = Date.parse(slot.end) + bufferMs;
      return !holds.some((hold) => start < hold.end && end > hold.start);
    });

    if (daySlots.length > 0) {
      byDate.push({ date: dateStr, slots: daySlots });
      if (opts.stopAfterFirstMatch) break;
    }
  }

  return { ok: true, byDate };
}
