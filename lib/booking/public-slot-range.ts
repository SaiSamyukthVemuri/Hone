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
import {
  getStudioWideDefaultsSafe,
  getStudioWideOverridesSafe,
} from "@/lib/booking/studio-wide-availability";
import { isPubliclyBookable } from "@/lib/booking/readiness";
import { countOpenWeeklyDays, readOpenStudioWideWeeklyDays } from "@/lib/booking/public-readiness";
import { horizonRangeInStudioTz } from "@/lib/booking/horizon";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { fetchAllRows } from "@/lib/export/paginate";
import { loadScopedAvailability } from "@/lib/booking/practitioner-availability";
import { narrowToNoPreference } from "@/lib/booking/no-preference-slots";
import { publicRangeContext } from "@/lib/booking/public-slots";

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

  const admin = createAdminClient();

  const [servicesRes, availabilityRes] = await Promise.all([
    admin
      .from("services")
      .select("id", { count: "exact", head: true })
      .eq("studio_id", studio.id)
      .eq("active", true),
    readOpenStudioWideWeeklyDays(admin, studio.id),
  ]);
  if (servicesRes.error || availabilityRes.error) {
    return { ok: false, error: "Availability could not be read." };
  }
  const openAvailabilityDaysCount = countOpenWeeklyDays(availabilityRes.data);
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

  const { data: service, error: serviceError } = await admin
    .from("services")
    .select("default_duration_minutes")
    .eq("id", params.serviceId)
    .eq("studio_id", studio.id)
    .eq("active", true)
    .maybeSingle();
  if (serviceError) return { ok: false, error: "Availability could not be read." };
  if (!service) return { ok: false, error: "Service not found." };

  const grouped = await loadPublicSlotsByDate(
    admin,
    publicRangeContext(
      studio,
      { id: params.serviceId, default_duration_minutes: service.default_duration_minutes as number },
      null,
    ),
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
  practitionerHoursEnabled?: boolean;
  practitionerId?: string | null;
  // Constraint: capacity on with no practitioner unions the service's eligible practitioners.
  anyAvailableServiceId?: string | null;
  excludeReservation?: ReservationExclusion;
  noPreferenceServiceId: string | null;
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
  if (ctx.noPreferenceServiceId != null && ctx.practitionerId == null && ctx.practitionerCapacityEnabled !== true) {
    const kept = await loadNoPreferenceSlotsByDate(admin, ctx, ctx.noPreferenceServiceId, sorted, now, opts);
    if (!kept.ok) return kept;
    return { ...kept, scanned: sorted, skippedOutsideHorizon };
  }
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

const NO_PREFERENCE_SCAN_WINDOW = 31;

async function loadNoPreferenceSlotsByDate(
  admin: ReturnType<typeof createAdminClient>,
  ctx: PublicRangeContext,
  serviceId: string,
  sorted: readonly string[],
  now: Date,
  opts: { stopAfterFirstMatch?: boolean },
): Promise<{ ok: true; byDate: Array<{ date: string; slots: Slot[] }> } | { ok: false; error: string }> {
  const narrow = (days: readonly { date: string; slots: Slot[] }[]) =>
    narrowToNoPreference(admin, ctx.studioId, serviceId, ctx.serviceDurationMinutes, days);
  try {
    if (!opts.stopAfterFirstMatch) {
      const grouped = await loadSlotsForAuthorizedDates(admin, ctx, sorted, now);
      if (!grouped.ok) return grouped;
      return { ok: true, byDate: await narrow(grouped.byDate) };
    }
    const firstOpen = await loadSlotsForAuthorizedDates(admin, ctx, sorted, now, { stopAfterFirstMatch: true });
    if (!firstOpen.ok) return firstOpen;
    const first = firstOpen.byDate[0];
    if (!first) return { ok: true, byDate: [] };
    const kept = await narrow([first]);
    if (kept.length > 0) return { ok: true, byDate: kept };
    for (let i = sorted.indexOf(first.date) + 1; i < sorted.length; i += NO_PREFERENCE_SCAN_WINDOW) {
      const window = await loadSlotsForAuthorizedDates(admin, ctx, sorted.slice(i, i + NO_PREFERENCE_SCAN_WINDOW), now);
      if (!window.ok) return window;
      const found = (await narrow(window.byDate))[0];
      if (found) return { ok: true, byDate: [found] };
    }
    return { ok: true, byDate: [] };
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("availability_read_failed:")) throw err;
    return { ok: false, error: "Availability could not be read." };
  }
}

export async function loadSlotsForAuthorizedDates(
  supabase: SupabaseClient,
  ctx: Omit<PublicRangeContext, "publicBookingHorizonMonths" | "noPreferenceServiceId">,
  sorted: readonly string[],
  now: Date,
  opts: SlotRangeOpts = {},
): Promise<SlotsByDate> {
  if (sorted.length === 0) return { ok: true, byDate: [] };
  const anyAvailable =
    ctx.practitionerCapacityEnabled === true && ctx.practitionerId == null && ctx.anyAvailableServiceId != null;
  if (!anyAvailable) return loadScopeSlots(supabase, ctx, sorted, now, opts);

  const ids = await anyAvailablePractitionerIds(supabase, ctx.studioId, ctx.anyAvailableServiceId!);
  if (ids === null) return { ok: false, error: "Availability could not be read." };
  const perPractitioner = await Promise.all(
    ids.map((practitionerId) =>
      loadScopeSlots(supabase, { ...ctx, practitionerId }, sorted, now, { ...opts, stopAfterFirstMatch: false }),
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

async function loadScopeSlots(
  supabase: SupabaseClient,
  ctx: Omit<PublicRangeContext, "publicBookingHorizonMonths" | "noPreferenceServiceId">,
  sorted: readonly string[],
  now: Date,
  opts: SlotRangeOpts,
): Promise<SlotsByDate> {
  const tz = ctx.timezone;
  const capacityOn = ctx.practitionerCapacityEnabled === true && ctx.practitionerId != null;
  const hoursOn =
    (ctx.practitionerCapacityEnabled === true || ctx.practitionerHoursEnabled === true) && ctx.practitionerId != null;
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;

  const rangeStartUtc = utcInstantFromLocal(first, "00:00", tz);
  const rangeEndUtc = new Date(
    utcInstantFromLocal(last, "00:00", tz).getTime() + 36 * 3600 * 1000,
  );

  let overrides: Array<{ effective_date: string } & Record<string, unknown>>;
  let defaults: Array<{ day_of_week: number } & Record<string, unknown>>;
  try {
    if (hoursOn) {
      const scoped = await loadScopedAvailability(
        supabase, ctx.studioId, { kind: "practitioner", practitionerId: ctx.practitionerId! }, first, last,
      );
      overrides = scoped.overrides;
      defaults = scoped.week;
    } else {
      [overrides, defaults] = (await Promise.all([
        getStudioWideOverridesSafe(supabase, ctx.studioId, first, last),
        getStudioWideDefaultsSafe(supabase, ctx.studioId),
      ])) as [typeof overrides, typeof defaults];
    }
  } catch {
    return { ok: false, error: "Availability could not be read." };
  }

  const [blockoutRes, reservationRes] = await Promise.all([
    supabase
      .from("studio_blockouts")
      .select("starts_on, ends_on")
      .eq("studio_id", ctx.studioId)
      .lte("starts_on", last)
      .gte("ends_on", first),
    fetchAllRows<ReservationRow>((from, to) => {
      const query = supabase
        .from("studio_calendar_reservations")
        .select("starts_at, ends_at, source_kind, source_id")
        .eq("studio_id", ctx.studioId)
        .lt("starts_at", rangeEndUtc.toISOString())
        .gt(
          "ends_at",
          reservationWindowStartUtc(
            rangeStartUtc,
            ctx.bufferMinutes ?? 0,
          ).toISOString(),
        );
      return (capacityOn ? query.eq("resource_key", ctx.practitionerId) : query)
        .order("starts_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);
    }),
  ]);
  if (blockoutRes.error || reservationRes.error) {
    return { ok: false, error: "Availability could not be read." };
  }

  const blockouts = (blockoutRes.data ?? []) as Array<{
    starts_on: string;
    ends_on: string;
  }>;
  const reservations = (reservationRes.data ?? []) as ReservationRow[];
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
      (overrideByDate.get(dateStr) ?? null) as never,
      (defaultByDow.get(weekdayOfLocalDate(dateStr)) ?? null) as never,
    );
    if (!isOpen || !openTime || !closeTime) continue;

    const dayStart = utcInstantFromLocal(dateStr, "00:00", tz).getTime();
    const dayEnd = dayStart + 36 * 3600 * 1000;
    const dayReservationStart = reservationWindowStartUtc(
      new Date(dayStart),
      buffer,
    ).getTime();
    const dayReservations = reservations.filter((r) => {
      const s = Date.parse(r.starts_at);
      const e = Date.parse(r.ends_at);
      return (
        Number.isFinite(s) &&
        Number.isFinite(e) &&
        s < dayEnd &&
        e > dayReservationStart
      );
    });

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
