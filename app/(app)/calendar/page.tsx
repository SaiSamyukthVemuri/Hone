import {
  getClientsForStudio,
  getPractitionersForStudio,
  requirePractitionerWithStudio,
} from "@/lib/supabase/queries";
import { clientDisplayName } from "@/lib/clients/identity";
import type { ServiceMenuItem } from "@/lib/booking/format";
import {
  getActiveServices,
  getAppointmentsForRange,
  getAvailabilityDefaults,
  getBlockouts,
  getOverridesForRange,
  getRecurringBreakOccurrencesForRange,
  getTimedBlocksForRange,
} from "@/lib/booking/queries";
import {
  addDays,
  localDateString,
  startOfWeek,
  todayInTz,
} from "@/lib/booking/tz";
import type {
  AppointmentWithPractitionerColor,
  RecurringBreakOccurrenceWithRule,
} from "@/lib/booking/queries";
import type { Service, StudioTimedBlock } from "@/lib/types/database";
import { PendingLink } from "@/components/pending-link";
import { ContentSwap } from "@/components/motion/content-swap";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { NowTime } from "./NowLine";
import { PractitionerWeek } from "./PractitionerWeek";
import { DayColumn } from "./DayColumn";
import { resolveCalendarDayAvailability, resolvePractitionerDayAvailability } from "@/lib/calendar/day-availability";
import { buildCalendarReturnParams } from "./calendar-return";
import {
  GRID_HEIGHT,
  HOUR_END,
  HOUR_START,
  ROW_HEIGHT_PX,
} from "./calendar-constants";
import {
  displayRecurringBreakLabel,
  formatHourLabel,
  monthDayLabel,
  TIMED_BLOCK_LABEL,
  weekdayLabel,
  weekRangeLabel,
} from "./calendar-format";
import { CalendarScrollArea } from "./CalendarScrollArea";
import { firstVisibleHour } from "./first-visible-hour";
import { CalendarToolbar } from "./CalendarToolbar";
import { isRealLocalDate } from "@/lib/business-analytics/period";
import { calendarLoadRange } from "@/lib/calendar/calendar-load-range";
import { calendarFingerprint } from "@/lib/calendar/change-fingerprint";
import { shouldShowReviewLink } from "@/lib/appointments/review-link";
import {
  CalendarMobileDayView,
  type MobileDayData,
} from "./CalendarMobileDayView";
import { MonthView, groupMonthAppointmentsByDate } from "./MonthView";
import { groupMonthBlockedByDate } from "./month-blocked";
import {
  firstOfMonthString,
  firstOfNextMonthString,
  firstOfPreviousMonthString,
  monthYearLabel,
} from "@/lib/booking/month-grid";
import { formatClockLabel, formatTimeForStudio, resolveTimeFormat, type TimeFormat } from "@/lib/booking/tz";
import { startPerfSpan, timed } from "@/lib/observability/perf-timing";
import { redirect } from "next/navigation";
import { buildTeamDay, teamColumnAllowsCreate, type TeamDayColumn } from "@/lib/calendar/team-day";
import { blockScopeNamesFor, liveScopedRows } from "@/lib/calendar/block-scope";
import { hasDayView, isInitialCalendarEntry, isTeamCalendar, type CalendarEntryParams } from "./initial-view";
import { teamDayGridTemplate } from "@/lib/calendar/team-day-layout";
import { getCalendarRebookSource } from "@/lib/calendar/rebook-source";
import { CalendarOpeningBooking } from "./CalendarOpeningPreview";
import { CalendarBlockTime } from "./CalendarBlockTime";
import { CalendarSidebar } from "./CalendarSidebar";
import { buildTimeInsights, insightPeriod } from "@/lib/calendar/time-insights";
import { getBoundaryCrossingAppointments } from "@/lib/calendar/boundary-appointments";
import { practitionerInitials } from "@/lib/calendar/practitioner-identity";
import { buildSidebarModel } from "@/lib/calendar/sidebar-model";
import {
  EMPTY_SELECTION_MESSAGE,
  filterBySelection,
  selectedPractitioners,
  withSelection,
} from "@/lib/calendar/practitioner-selection";

import { withDashboardRebook, type DashboardRebook } from "@/lib/calendar/dashboard-rebook";
import { loadDashboardRebook } from "./load-dashboard-rebook";

type Search = Promise<CalendarEntryParams & {
  rebookPeriod?: string;
  layout?: string;
  find?: string;
  people?: string;
  rebook?: string;
}>;

function findTimeServices(services: Service[]) {
  return services.map(({ id, name, default_duration_minutes, staff_booking }) => ({
    id, name: staff_booking === "enabled" ? `${name} · Staff only` : name, default_duration_minutes,
  }));
}

function quickBookService(service: Service): ServiceMenuItem {
  return {
    id: service.id,
    name: service.name,
    ...(service.staff_booking === "enabled" ? { staff_booking: service.staff_booking } : {}),
    modality: service.modality,
    sort_order: service.sort_order,
    default_duration_minutes: service.default_duration_minutes,
    price_cents: service.price_cents,
  };
}

function parseView(raw: string | undefined): "day" | "week" | "month" {
  return raw === "month" ? "month" : raw === "day" ? "day" : "week";
}

const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

function startGridReads(studioId: string) {
  const domain = startPerfSpan("calendar.domain");
  const practitioners = getPractitionersForStudio(studioId);
  const grid = Promise.all([
    practitioners,
    getBlockouts(studioId),
    getActiveServices(studioId, { forStaffBooking: true }),
    getClientsForStudio(studioId, "calendar"),
    getAvailabilityDefaults(studioId),
  ]);
  // Constraint: a read may reject while we await the roster. Both views await the original promise.
  grid.catch(() => undefined);
  return { domain, practitioners, grid };
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Search;
}) {
  const { practitioner, studio } = await timed("calendar.identity", () =>
    requirePractitionerWithStudio(),
  );
  const timeFormat = resolveTimeFormat(studio);
  const isOwner = practitioner.role === "owner";
  const reviewAssignmentsHref: Promise<string | undefined> = isOwner
    ? shouldShowReviewLink(studio.id).then(
        (show) => (show ? "/calendar/check-practitioner" : undefined),
        () => "/calendar/check-practitioner",
      )
    : Promise.resolve(undefined);
  const params = await searchParams;
  const today = todayInTz(studio.timezone);
  const rebook = await loadDashboardRebook(params.rebook, params.rebookPeriod, studio, today, timeFormat);
  if (params.rebook !== undefined && !rebook) {
    return (
      <section className="space-y-3">
        <h1 className="text-xl font-semibold">This visit is unavailable for rebooking</h1>
        <PendingLink href="/dashboard" pendingLabel="Returning…" className="text-sm underline">Back to dashboard</PendingLink>
      </section>
    );
  }
  let view = parseView(params.view);

  const initialReads = isInitialCalendarEntry(params) && studio.practitioner_capacity_enabled === true
    ? startGridReads(studio.id)
    : undefined;
  if (initialReads && isTeamCalendar(true, await initialReads.practitioners)) view = "day";

  if (view === "day") {
    return renderTeamDayView({
      initialReads,
      rebook,
      studio,
      timeFormat,
      today,
      isOwner,
      practitioner,
      dayParam: params.day,
      rebookId: params.rebook,
      peopleParam: params.people,
      reviewAssignmentsHref,
    });
  }

  if (view === "month") {
    return renderMonthView({
      rebook,
      studio,
      timeFormat,
      today,
      monthParam: params.month,
      dayParam: params.day,
      lastWeekParam: params.week,
      rebookId: params.rebook,
      peopleParam: params.people,
      isOwner,
      ownFirstId: isOwner ? null : practitioner.id,
      viewerId: practitioner.id,
      reviewAssignmentsHref,
    });
  }

  const weekStartParam = params.day ?? params.week ?? startOfWeek(today);
  const weekStart = startOfWeek(weekStartParam);
  const weekEnd = addDays(weekStart, 6);
  const initialSelectedDate =
    params.day ?? (today >= weekStart && today <= weekEnd ? today : weekStart);

  const { startUtc, endUtc } = calendarLoadRange("week", weekStart, studio.timezone);
  const reads = initialReads ?? startGridReads(studio.id);

  const [
    appointments,
    [activePractitioners, blockouts, services, clients, availabilityDefaults],
    timedBlocks,
    recurringOccurrences,
    availabilityOverrides,
    boundaryCrossers,
    rebookSource,
  ] = await Promise.all([
    getAppointmentsForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    reads.grid,
    getTimedBlocksForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getRecurringBreakOccurrencesForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    getOverridesForRange(studio.id, weekStart, weekEnd),
    getBoundaryCrossingAppointments(studio.id, startUtc),
    getCalendarRebookSource(studio.id, params.rebook),
  ]);
  reads.domain.end();
  const changeProbe = {
    view: "week" as const,
    anchor: weekStart,
    fingerprint: calendarFingerprint({
      appointments,
      timedBlocks,
      blockouts,
      occurrences: recurringOccurrences,
    }),
  };

  const sidebar = buildSidebarModel(activePractitioners, params.people);
  const visibleAppointments = filterBySelection(appointments, sidebar.selection);
  const insights = buildTimeInsights({
    appointments: [...appointments, ...boundaryCrossers],
    period: insightPeriod(startUtc, endUtc),
    selection: sidebar.selection,
    periodLabel: weekRangeLabel(weekStart, weekEnd),
    practitioners: sidebar.practitioners,
  });

  const availabilityForDate = (date: string, dayOfWeek: number) => resolveCalendarDayAvailability({
    date, dayOfWeek, defaults: availabilityDefaults, overrides: availabilityOverrides,
    capacityEnabled: studio.practitioner_capacity_enabled === true,
    activePractitionerIds: (studio.practitioner_capacity_enabled === true ? activePractitioners : []).map((p) => p.id),
  });
  function isClosedDate(date: string, dow: number): boolean {
    return availabilityForDate(date, dow).closedDay;
  }

  const drawerServices = services.map(quickBookService);
  const drawerClients = clients.map((c) => ({
    id: c.id,
    name: c.name,
    preferred_name: c.preferred_name ?? null,
    email: c.email,
    phone: c.phone,
    pronouns: c.pronouns,
  }));

  const blockScopeNames = blockScopeNamesFor(studio.practitioner_capacity_enabled === true, activePractitioners);

  const prevWeek = addDays(weekStart, -7);
  const nextWeek = addDays(weekStart, 7);

  const returnTo = buildCalendarReturnParams({ view: "week", week: weekStart });

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const byDate = new Map<string, AppointmentWithPractitionerColor[]>();
  for (const a of visibleAppointments) {
    if (a.status === "cancelled") continue;
    const localDate = localDateString(new Date(a.starts_at), studio.timezone);
    const arr = byDate.get(localDate) ?? [];
    arr.push(a);
    byDate.set(localDate, arr);
  }

  const blockoutReasonByDate = new Map<string, string | null>();
  for (const b of blockouts) {
    for (let d = b.starts_on; d <= b.ends_on; d = addDays(d, 1)) {
      if (!blockoutReasonByDate.has(d)) blockoutReasonByDate.set(d, b.reason);
    }
  }

  const timedBlocksByDate = new Map<string, StudioTimedBlock[]>();
  for (const tb of liveScopedRows(studio.practitioner_capacity_enabled === true, timedBlocks)) {
    const localDate = localDateString(new Date(tb.starts_at), studio.timezone);
    const arr = timedBlocksByDate.get(localDate) ?? [];
    arr.push(tb);
    timedBlocksByDate.set(localDate, arr);
  }

  const recurringByDate = new Map<string, RecurringBreakOccurrenceWithRule[]>();
  for (const occ of liveScopedRows(studio.practitioner_capacity_enabled === true, recurringOccurrences)) {
    const localDate = localDateString(new Date(occ.starts_at), studio.timezone);
    const arr = recurringByDate.get(localDate) ?? [];
    arr.push(occ);
    recurringByDate.set(localDate, arr);
  }

  const mobileDays: MobileDayData[] = days.map((date, i) => ({
    date,
    weekdayShort: weekdayLabel(i),
    monthDayLabel: monthDayLabel(date),
    appts: byDate.get(date) ?? [],
    timedBlocks: timedBlocksByDate.get(date) ?? [],
    recurringBreaks: recurringByDate.get(date) ?? [],
    availability: availabilityForDate(date, i).availability,
    closedDay: isClosedDate(date, i),
    blocked: blockoutReasonByDate.has(date),
    blockedReason: blockoutReasonByDate.get(date) ?? null,
    isToday: date === today,
  }));

  const hasDayViewForStudio = hasDayView(activePractitioners);
  const shownPeople = selectedPractitioners(sidebar.practitioners, sidebar.selection);
  const multiPersonWeek = isTeamCalendar(studio.practitioner_capacity_enabled === true, activePractitioners) && shownPeople.length > 1;
  const explicitTimeGrid = params.layout === "grid";
  const byPractitioner = multiPersonWeek && !explicitTimeGrid;
  const gridParam = explicitTimeGrid ? "&layout=grid" : "";
  const hours = byPractitioner ? Object.fromEntries(shownPeople.map(p => [p.id, days.map((date, dayOfWeek) =>
    resolvePractitionerDayAvailability({ date, dayOfWeek, defaults: availabilityDefaults, overrides: availabilityOverrides,
      practitionerId: p.id, capacityEnabled: true }).availability)])) : {};
  return (
    <CalendarSidebar
      rebook={rebook}
      key={`${studio.id}:${practitioner.id}:${params.rebook ?? "calendar"}`}
      studioId={studio.id}
      viewerId={practitioner.id}
      view="week"
      anchorDate={initialSelectedDate}
      selectedDate={initialSelectedDate}
      today={today}
      practitioners={sidebar.practitioners}
      selectedIds={sidebar.selectedIds}
      selectionParam={sidebar.param}
      ownFirstId={isOwner ? null : practitioner.id}
      insights={insights}
      findTime={{ services: findTimeServices(services), isOwner, timeFormat, hasDayView: hasDayViewForStudio,
        rebookId: params.rebook, rebook: rebookSource, clientName: displayNameOf(drawerClients.find((c) => c.id === rebookSource?.clientId)) }}
    >
    <div className="flex min-w-0 flex-col gap-4">
      <CalendarToolbar
        rebook={rebook}
        view="week"
        changeProbe={changeProbe}
        rangeLabel={weekRangeLabel(weekStart, weekEnd)}
        timezone={studio.timezone}
        weekHref={withSelection(`/calendar?view=week&week=${weekStart}${gridParam}`, sidebar.param)}
        monthHref={withSelection(`/calendar?view=month&month=${firstOfMonthString(initialSelectedDate)}&week=${weekStart}&day=${initialSelectedDate}`, sidebar.param)}
        dayHref={
          hasDayViewForStudio
            ? withSelection(`/calendar?view=day&day=${initialSelectedDate}`, sidebar.param)
            : undefined
        }
        prevHref={withSelection(`/calendar?week=${prevWeek}${gridParam}`, sidebar.param)}
        todayHref={withSelection(`/calendar?view=week${gridParam}`, sidebar.param)}
        nextHref={withSelection(`/calendar?week=${nextWeek}${gridParam}`, sidebar.param)}
        upcomingHref="/calendar/upcoming"
        reviewAssignmentsHref={await reviewAssignmentsHref}
        hideStepNavOnMobile={!byPractitioner}
      >
        <CalendarBlockTime key={initialSelectedDate} showTrigger={byPractitioner} date={initialSelectedDate} studioTimezone={studio.timezone} blockScopeNames={blockScopeNames} isOwner={isOwner} currentPractitionerId={practitioner.id} currentPractitionerName={practitioner.display_name} />
      </CalendarToolbar>
      <CalendarOpeningBooking date={initialSelectedDate} clientId={rebookSource?.clientId} clients={drawerClients}
        services={drawerServices} studioTimezone={studio.timezone} timeFormat={timeFormat} isOwner={isOwner}
        capacityEnabled={studio.practitioner_capacity_enabled === true} viewer={{id: practitioner.id, name: practitioner.display_name}} />
      {multiPersonWeek && <SegmentedControl
        kind="links"
        compact
        label="Week layout"
        className="self-start"
        current={byPractitioner ? "people" : "grid"}
        pendingLabel="Loading week…"
        items={[{ key: "people" as const, label: "By practitioner", grid: false }, { key: "grid" as const, label: "Time grid", grid: true }].map(({ key, label, grid }) => {
          const query = new URLSearchParams({ view: "week", day: initialSelectedDate });
          if (grid) query.set("layout", "grid");
          if (params.rebook) query.set("rebook", params.rebook);
          if (params.find) query.set("find", params.find);
          return { key, label, href: withSelection(`/calendar?${query}`, sidebar.param) };
        })}
      />}
      {days.some((date, dow) => availabilityForDate(date, dow).hoursVary) && (
        <p className="text-sm text-neutral-600">
          Hours vary by practitioner. Check availability for the practitioner you select when booking.
        </p>
      )}

      <ContentSwap swapKey={`week:${weekStart}:${byPractitioner}`} reveal className="flex min-w-0 flex-col gap-4">
      {sidebar.selection.mode === "none" ? (
        <EmptySelection />
      ) : byPractitioner ? (
        <PractitionerWeek days={mobileDays} initialDate={initialSelectedDate} practitioners={shownPeople}
          hours={hours} tz={studio.timezone} timeFormat={timeFormat} returnTo={returnTo} />
      ) : (
      <>
      <CalendarMobileDayView
        days={mobileDays}
        initialDate={initialSelectedDate}
        today={today}
        tz={studio.timezone}
        timeFormat={timeFormat}
        isOwner={isOwner}
        practitionerCapacityEnabled={studio.practitioner_capacity_enabled === true}
        currentPractitionerId={practitioner.id}
        currentPractitionerName={practitioner.display_name}
        clients={drawerClients}
        services={drawerServices}
        returnTo={returnTo}
        blockScopeNames={blockScopeNames}
        selectionParam={sidebar.param}
        timeGrid={explicitTimeGrid}
      />

      <CalendarScrollArea desktopOnly period={weekStart} firstHour={firstVisibleHour(mobileDays, studio.timezone)} className="hidden max-h-[calc(100dvh-13rem)] overflow-y-auto rounded-xl border border-neutral-200 bg-white shadow-sm md:block dark:border-neutral-800 dark:bg-neutral-950">
        <div>
          <div className="sticky top-0 z-20 grid grid-cols-[60px_repeat(7,_minmax(0,1fr))] border-b border-line-strong bg-surface">
            <div className="sticky left-0 z-30 border-r border-neutral-200 bg-surface dark:border-neutral-800" />
            {days.map((date, i) => {
              const isToday = date === today;
              return (
                <div
                  key={date}
                  data-testid="week-day-header"
                  data-date={date}
                  className={
                    "border-l border-neutral-300 px-3 py-2.5 dark:border-neutral-700" +
                    (isToday
                      ? " border-t-[3px] border-t-sky-600 bg-sky-200 dark:border-t-sky-400 dark:bg-sky-900/60"
                      : "")
                  }
                >
                  <div
                    className={
                      "text-[11px] " +
                      (isToday
                        ? "font-semibold text-neutral-900 dark:text-neutral-100"
                        : "font-medium text-neutral-500 dark:text-neutral-400")
                    }
                  >
                    {weekdayLabel(i)}
                  </div>
                  <div
                    className={
                      "text-sm " +
                      (isToday
                        ? "font-semibold text-neutral-900 dark:text-neutral-100"
                        : "font-normal text-neutral-700 dark:text-neutral-300")
                    }
                  >
                    {monthDayLabel(date)}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-[60px_repeat(7,_minmax(0,1fr))]">
            <div
              className="sticky left-0 z-[15] border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
              style={{ height: GRID_HEIGHT }}
            >
              {days.includes(today) && <NowTime tz={studio.timezone} timeFormat={timeFormat} />}
              {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i).map(
                (h) => (
                  <div
                    key={h}
                    style={{
                      top: (h - HOUR_START) * 2 * ROW_HEIGHT_PX,
                      height: 2 * ROW_HEIGHT_PX,
                    }}
                    className="absolute inset-x-0 border-b border-neutral-200 px-2 pt-1 text-right text-[11px] font-medium tabular-nums text-fg-muted dark:border-neutral-800"
                  >
                    {formatHourLabel(h)}
                  </div>
                ),
              )}
            </div>
            {days.map((date, i) => (
              <DayColumn
                key={date}
                date={date}
                appts={byDate.get(date) ?? []}
                timedBlocks={timedBlocksByDate.get(date) ?? []}
                recurringBreaks={recurringByDate.get(date) ?? []}
                blocked={blockoutReasonByDate.has(date)}
                blockedReason={blockoutReasonByDate.get(date) ?? null}
                tz={studio.timezone}
                timeFormat={timeFormat}
                isOwner={isOwner}
                practitionerCapacityEnabled={studio.practitioner_capacity_enabled === true}
                currentPractitionerId={practitioner.id}
                currentPractitionerName={practitioner.display_name}
                clients={drawerClients}
                services={drawerServices}
                isToday={date === today}
                availability={availabilityForDate(date, i).availability}
                closedDay={isClosedDate(date, i)}
                returnTo={returnTo}
                blockScopeNames={blockScopeNames}
              />
            ))}
          </div>
        </div>
      </CalendarScrollArea>

      <p className="hidden text-xs text-neutral-500 md:block">
        Click an empty time slot to draft a new appointment, or drag to
        select a duration. Click an appointment for details.
      </p>
      </>
      )}
      </ContentSwap>
    </div>
    </CalendarSidebar>
  );
}

async function renderMonthView(opts: {
  rebook: DashboardRebook | null;
  studio: { id: string; timezone: string; practitioner_capacity_enabled?: boolean };
  timeFormat: TimeFormat;
  today: string;
  monthParam: CalendarEntryParams["month"];
  dayParam: string | undefined;
  lastWeekParam: string | undefined;
  peopleParam: string | undefined;
  rebookId?: string;
  isOwner: boolean;
  ownFirstId: string | null;
  viewerId: string;
  reviewAssignmentsHref: Promise<string | undefined>;
}) {
  const { rebook, studio, timeFormat, today, monthParam, lastWeekParam, peopleParam, isOwner, ownFirstId, viewerId, reviewAssignmentsHref } = opts;
  const monthDate = typeof monthParam === "string" && /^\d{4}-\d{2}$/.test(monthParam)
    ? `${monthParam}-01`
    : monthParam;
  const monthAnchor = firstOfMonthString(isRealLocalDate(monthDate) ? monthDate : today);
  const monthEnd = firstOfNextMonthString(monthAnchor);
  const requestedDay = opts.dayParam;
  const initialDay = today >= monthAnchor && today < monthEnd ? today : monthAnchor;
  const selectedDate = requestedDay && DATE_PARAM_RE.test(requestedDay) &&
    requestedDay >= monthAnchor && requestedDay <= addDays(monthEnd, -1) ? requestedDay : initialDay;
  const prevMonth = firstOfPreviousMonthString(monthAnchor);
  const nextMonth = firstOfNextMonthString(monthAnchor);

  const { startUtc, endUtc } = calendarLoadRange("month", monthAnchor, studio.timezone);

  const domain = startPerfSpan("calendar.domain");
  const [
    appointments,
    availabilityDefaults,
    availabilityOverrides,
    blockouts,
    timedBlocks,
    recurringOccurrences,
    activePractitioners,
    services,
    boundaryCrossers,
    rebookSource,
  ] = await Promise.all([
    getAppointmentsForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    getAvailabilityDefaults(studio.id),
    getOverridesForRange(studio.id, monthAnchor, monthEnd),
    getBlockouts(studio.id),
    getTimedBlocksForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getRecurringBreakOccurrencesForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    getPractitionersForStudio(studio.id),
    getActiveServices(studio.id, { forStaffBooking: true }),
    getBoundaryCrossingAppointments(studio.id, startUtc),
    getCalendarRebookSource(studio.id, opts.rebookId),
  ]);
  domain.end();
  const changeProbe = {
    view: "month" as const,
    anchor: monthAnchor,
    fingerprint: calendarFingerprint({
      appointments,
      timedBlocks,
      blockouts,
      occurrences: recurringOccurrences,
    }),
  };

  const sidebar = buildSidebarModel(activePractitioners, peopleParam);
  const visibleAppointments = filterBySelection(appointments, sidebar.selection);
  const insights = buildTimeInsights({
    appointments: [...appointments, ...boundaryCrossers],
    period: insightPeriod(startUtc, endUtc),
    selection: sidebar.selection,
    periodLabel: monthYearLabel(monthAnchor),
    practitioners: sidebar.practitioners,
  });

  const availabilityForDate = (dateStr: string) => {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return resolveCalendarDayAvailability({
      date: dateStr, dayOfWeek: dow, defaults: availabilityDefaults, overrides: availabilityOverrides,
      capacityEnabled: studio.practitioner_capacity_enabled === true,
      activePractitionerIds: (studio.practitioner_capacity_enabled === true ? activePractitioners : []).map((p) => p.id),
    });
  };
  function isClosedDate(dateStr: string): boolean {
    return availabilityForDate(dateStr).closedDay;
  }

  const appointmentsByDate = groupMonthAppointmentsByDate(
    visibleAppointments,
    studio.timezone,
    (iso, tz) => formatTimeForStudio(new Date(iso), tz, timeFormat),
  );

  const blockedByDate = groupMonthBlockedByDate(
    blockouts,
    liveScopedRows(studio.practitioner_capacity_enabled === true, timedBlocks),
    liveScopedRows(studio.practitioner_capacity_enabled === true, recurringOccurrences),
    studio.timezone,
    isClosedDate,
    blockScopeNamesFor(studio.practitioner_capacity_enabled === true, activePractitioners),
  );

  const lastWeekHref = opts.dayParam ? `/calendar?view=week&day=${selectedDate}` : `/calendar?view=week${
    lastWeekParam ? `&week=${lastWeekParam}` : ""
  }`;

  const hasDayViewForStudio = hasDayView(activePractitioners);
  return (
    <CalendarSidebar
      rebook={rebook}
      key={`${studio.id}:${viewerId}:${opts.rebookId ?? "calendar"}`}
      studioId={studio.id}
      viewerId={viewerId}
      view="month"
      anchorDate={monthAnchor}
      selectedDate={selectedDate}
      today={today}
      practitioners={sidebar.practitioners}
      selectedIds={sidebar.selectedIds}
      selectionParam={sidebar.param}
      ownFirstId={ownFirstId}
      insights={insights}
      findTime={{ services: findTimeServices(services), isOwner, timeFormat, hasDayView: hasDayViewForStudio,
        rebookId: opts.rebookId, rebook: rebookSource }}
    >
    <div className="flex min-w-0 flex-col gap-4">
      <CalendarToolbar
        rebook={rebook}
        view="month"
        changeProbe={changeProbe}
        rangeLabel={monthYearLabel(monthAnchor)}
        timezone={studio.timezone}
        weekHref={withSelection(lastWeekHref, sidebar.param)}
        monthHref={withSelection(`/calendar?view=month&month=${monthAnchor}&day=${selectedDate}`, sidebar.param)}
        dayHref={
          hasDayViewForStudio
            ? withSelection(`/calendar?view=day&day=${selectedDate}`, sidebar.param)
            : undefined
        }
        prevHref={withSelection(`/calendar?view=month&month=${prevMonth}`, sidebar.param)}
        todayHref={withSelection("/calendar?view=month", sidebar.param)}
        nextHref={withSelection(`/calendar?view=month&month=${nextMonth}`, sidebar.param)}
        upcomingHref="/calendar/upcoming"
        reviewAssignmentsHref={await reviewAssignmentsHref}
        hideStepNavOnMobile={false}
      >
        <CalendarBlockTime date={selectedDate} studioTimezone={studio.timezone} isOwner={isOwner} currentPractitionerId={viewerId}
          blockScopeNames={blockScopeNamesFor(studio.practitioner_capacity_enabled === true, activePractitioners)}
          currentPractitionerName={activePractitioners.find(p => p.id === viewerId)?.display_name?.trim() || "Practitioner"} />
      </CalendarToolbar>
      {Array.from({ length: 31 }, (_, i) => addDays(monthAnchor, i))
        .filter((date) => date < monthEnd).some((date) => availabilityForDate(date).hoursVary) && (
        <p className="text-sm text-neutral-600">
          Hours vary by practitioner. Check availability for the practitioner you select when booking.
        </p>
      )}

      <ContentSwap swapKey={`month:${monthAnchor}`} reveal>
      {sidebar.selection.mode === "none" ? (
        <EmptySelection />
      ) : (
        <MonthView
          rebook={rebook}
          monthAnchor={monthAnchor}
          selectedDate={selectedDate}
          hasDayView={hasDayViewForStudio}
          appointmentsByDate={appointmentsByDate}
          blockedByDate={blockedByDate}
          today={today}
          isClosedDate={isClosedDate}
          selectionParam={sidebar.param}
        />
      )}
      </ContentSwap>
    </div>
    </CalendarSidebar>
  );
}

async function renderTeamDayView(opts: {
  initialReads?: ReturnType<typeof startGridReads>;
  rebook: DashboardRebook | null;
  studio: { id: string; timezone: string; practitioner_capacity_enabled?: boolean };
  timeFormat: TimeFormat;
  today: string;
  isOwner: boolean;
  practitioner: { id: string; display_name: string };
  dayParam: string | undefined;
  peopleParam: string | undefined;
  rebookId?: string;
  reviewAssignmentsHref: Promise<string | undefined>;
}) {
  const { rebook, studio, timeFormat, today, isOwner, practitioner, peopleParam, reviewAssignmentsHref } = opts;
  const date = opts.dayParam && DATE_PARAM_RE.test(opts.dayParam) ? opts.dayParam : today;
  const capacityEnabled = studio.practitioner_capacity_enabled === true;

  const [y, m, d] = date.split("-").map(Number);
  const dayOfWeek = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const { startUtc, endUtc } = calendarLoadRange("day", date, studio.timezone);
  const reads = opts.initialReads ?? startGridReads(studio.id);

  const rebookLookup = opts.rebookId
    ? reads.practitioners.then(active =>
        hasDayView(active) ? getCalendarRebookSource(studio.id, opts.rebookId) : null,
      )
    : null;
  const [
    appointments,
    [activePractitioners, blockouts, services, clients, availabilityDefaults],
    timedBlocks,
    recurringOccurrences,
    availabilityOverrides,
    boundaryCrossers,
    rebookSource,
  ] = await Promise.all([
    getAppointmentsForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    reads.grid,
    getTimedBlocksForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getRecurringBreakOccurrencesForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    getOverridesForRange(studio.id, date, date),
    getBoundaryCrossingAppointments(studio.id, startUtc),
    rebookLookup,
  ]);
  reads.domain.end();
  const changeProbe = {
    view: "day" as const,
    anchor: date,
    fingerprint: calendarFingerprint({
      appointments,
      timedBlocks,
      blockouts,
      occurrences: recurringOccurrences,
    }),
  };

  if (!hasDayView(activePractitioners)) {
    redirect(withDashboardRebook(`/calendar?day=${date}`, rebook));
  }

  const sidebar = buildSidebarModel(activePractitioners, peopleParam);
  const shownPractitioners = selectedPractitioners(activePractitioners, sidebar.selection);
  const shownAppointments = filterBySelection(appointments, sidebar.selection);
  const insights = buildTimeInsights({
    appointments: [...appointments, ...boundaryCrossers],
    period: insightPeriod(startUtc, endUtc),
    selection: sidebar.selection,
    periodLabel: `${weekdayLabel(dayOfWeek)}, ${monthDayLabel(date)}`,
    practitioners: sidebar.practitioners,
  });

  const { columns, notWorking } = buildTeamDay({
    date,
    dayOfWeek,
    tz: studio.timezone,
    practitioners: shownPractitioners,
    appointments: shownAppointments,
    timedBlocks,
    recurringBreaks: recurringOccurrences,
    defaults: availabilityDefaults,
    overrides: availabilityOverrides,
    capacityEnabled,
  });

  const blockout = blockouts.find((b) => b.starts_on <= date && date <= b.ends_on) ?? null;
  const drawerServices = services.map(quickBookService);
  const drawerClients = clients.map((c) => ({
    id: c.id,
    name: c.name,
    preferred_name: c.preferred_name ?? null,
    email: c.email,
    phone: c.phone,
    pronouns: c.pronouns,
  }));
  const returnTo = buildCalendarReturnParams({ view: "day", day: date });
  const blockScopeNames = blockScopeNamesFor(capacityEnabled, activePractitioners);
  const gridColumns = teamDayGridTemplate(columns.length);

  return (
    <CalendarSidebar
      rebook={rebook}
      key={`${studio.id}:${practitioner.id}:${opts.rebookId ?? "calendar"}`}
      studioId={studio.id}
      viewerId={practitioner.id}
      view="day"
      anchorDate={date}
      selectedDate={date}
      today={today}
      practitioners={sidebar.practitioners}
      selectedIds={sidebar.selectedIds}
      selectionParam={sidebar.param}
      ownFirstId={isOwner ? null : practitioner.id}
      insights={insights}
      findTime={{ services: findTimeServices(services), isOwner, timeFormat, hasDayView: true,
        rebookId: opts.rebookId, rebook: rebookSource, clientName: displayNameOf(drawerClients.find((c) => c.id === rebookSource?.clientId)) }}
    >
    <div className="flex min-w-0 flex-col gap-4">
      <CalendarToolbar
        rebook={rebook}
        view="day"
        changeProbe={changeProbe}
        rangeLabel={`${weekdayLabel(dayOfWeek)}, ${monthDayLabel(date)}, ${y}`}
        timezone={studio.timezone}
        dayHref={withSelection(`/calendar?view=day&day=${date}`, sidebar.param)}
        weekHref={withSelection(`/calendar?day=${date}`, sidebar.param)}
        monthHref={withSelection(`/calendar?view=month&month=${firstOfMonthString(date)}&day=${date}`, sidebar.param)}
        prevHref={withSelection(`/calendar?view=day&day=${addDays(date, -1)}`, sidebar.param)}
        todayHref={withSelection("/calendar?view=day", sidebar.param)}
        nextHref={withSelection(`/calendar?view=day&day=${addDays(date, 1)}`, sidebar.param)}
        upcomingHref="/calendar/upcoming"
        reviewAssignmentsHref={await reviewAssignmentsHref}
        hideStepNavOnMobile={false}
      >
        <CalendarBlockTime date={date} studioTimezone={studio.timezone} blockScopeNames={blockScopeNames} isOwner={isOwner}
          currentPractitionerId={practitioner.id} currentPractitionerName={practitioner.display_name} />
      </CalendarToolbar>
      <CalendarOpeningBooking date={date} clientId={rebookSource?.clientId} clients={drawerClients}
        services={drawerServices} studioTimezone={studio.timezone} timeFormat={timeFormat} isOwner={isOwner}
        capacityEnabled={capacityEnabled} viewer={{id: practitioner.id, name: practitioner.display_name}} />
      {notWorking.length > 0 && (
        <p data-testid="team-day-not-working" className="text-sm text-neutral-600 dark:text-neutral-400">
          Not working today: {notWorking.map((p) => p.name).join(", ")}
        </p>
      )}

      <ContentSwap swapKey={`day:${date}`} reveal>
      <CalendarScrollArea
        period={date}
        firstHour={firstVisibleHour(columns, studio.timezone)}
        data-testid="team-day-view"
        data-date={date}
        data-column-count={columns.length}
        className="max-h-[calc(100dvh-13rem)] overflow-auto overscroll-contain rounded-xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-950"
      >
        {sidebar.selection.mode === "none" ? (
          <EmptySelection />
        ) : columns.length === 0 ? (
          <p data-testid="team-day-empty" className="px-4 py-10 text-center text-sm text-neutral-600 dark:text-neutral-400">
            No practitioner is working on this day.
          </p>
        ) : (
        <div className="min-w-fit">
          <div
            className="sticky top-0 z-20 grid border-b border-line-strong bg-surface"
            style={{ gridTemplateColumns: gridColumns }}
          >
            <div className="sticky left-0 z-30 border-r border-neutral-200 bg-surface dark:border-neutral-800" />
            {columns.map((c) => (
              <TeamDayColumnHeader key={c.practitionerId ?? "unassigned"} column={c} timeFormat={timeFormat} />
            ))}
          </div>
          <div className="grid" style={{ gridTemplateColumns: gridColumns }}>
            <div
              className="sticky left-0 z-[15] border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
              style={{ height: GRID_HEIGHT }}
            >
              {date === today && <NowTime tz={studio.timezone} timeFormat={timeFormat} />}
              {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i).map(
                (h) => (
                  <div
                    key={h}
                    style={{
                      top: (h - HOUR_START) * 2 * ROW_HEIGHT_PX,
                      height: 2 * ROW_HEIGHT_PX,
                    }}
                    className="absolute inset-x-0 border-b border-neutral-200 px-2 pt-1 text-right text-[11px] font-medium tabular-nums text-fg-muted dark:border-neutral-800"
                  >
                    {formatHourLabel(h)}
                  </div>
                ),
              )}
            </div>
            {columns.map((c) => (
              <div
                key={c.practitionerId ?? "unassigned"}
                data-testid="team-day-column"
                data-practitioner-id={c.practitionerId ?? ""}
                data-date={date}
              >
                <DayColumn
                  date={date}
                  appts={c.appts}
                  timedBlocks={c.timedBlocks}
                  recurringBreaks={c.recurringBreaks}
                  blocked={blockout !== null}
                  blockedReason={blockout?.reason ?? null}
                  tz={studio.timezone}
                  timeFormat={timeFormat}
                  isOwner={isOwner}
                  practitionerCapacityEnabled={capacityEnabled}
                  currentPractitionerId={practitioner.id}
                  currentPractitionerName={practitioner.display_name}
                  clients={drawerClients}
                  services={drawerServices}
                  isToday={date === today}
                  availability={c.availability}
                  closedDay={c.closedDay}
                  returnTo={returnTo}
                  blockScopeNames={blockScopeNames}
                  teamColumn={{
                    practitionerId: c.practitionerId,
                    name: c.name,
                    accentClass: c.headerBgClass,
                    workingHours: c.hours.window,
                    unenforced: [
                      ...c.unenforcedTimedBlocks.map((b) => ({
                        id: b.id, label: TIMED_BLOCK_LABEL[b.category] ?? "Unavailable", starts_at: b.starts_at, ends_at: b.ends_at,
                      })),
                      ...c.unenforcedRecurringBreaks.map((o) => ({
                        id: o.id, label: displayRecurringBreakLabel(o.rule?.label), starts_at: o.starts_at, ends_at: o.ends_at,
                      })),
                    ],
                    allowCreate: teamColumnAllowsCreate({
                      active: c.active,
                      isOwner,
                      columnPractitionerId: c.practitionerId,
                      viewerPractitionerId: practitioner.id,
                    }),
                  }}
                />
              </div>
            ))}
          </div>
        </div>
        )}
      </CalendarScrollArea>
      </ContentSwap>

      <p className="hidden text-xs text-neutral-500 md:block">
        Click an empty time in a practitioner&apos;s column to book them, or drag
        to choose a duration. Click an appointment for details.
      </p>
    </div>
    </CalendarSidebar>
  );
}

function EmptySelection() {
  return (
    <p
      data-testid="calendar-empty-selection"
      role="status"
      className="rounded-xl border border-neutral-200 bg-white px-4 py-10 text-center text-sm text-neutral-600 shadow-sm dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-400"
    >
      {EMPTY_SELECTION_MESSAGE}
    </p>
  );
}

function TeamDayColumnHeader({
  column,
  timeFormat,
}: {
  column: TeamDayColumn;
  timeFormat: TimeFormat;
}) {
  const own = column.hours.window;
  const hours = !column.active
    ? column.practitionerId === null
      ? "No practitioner"
      : "Not on the active team"
    : own === null
      ? "Hours not set"
      : !own.isOpen
        ? "Off today"
        : own.openTime && own.closeTime
          ? `${formatClockLabel(own.openTime.slice(0, 5), timeFormat)} – ${formatClockLabel(own.closeTime.slice(0, 5), timeFormat)}`
          : "Open";
  const studioHours = column.active && own !== null && column.hours.source === "studio";
  return (
    <div
      data-testid="team-day-column-header"
      data-practitioner-id={column.practitionerId ?? ""}
      data-color={column.colorLabel}
      className="relative min-w-0 border-l border-neutral-300 px-3 pb-2 pt-3 dark:border-neutral-700"
    >
      <span aria-hidden="true" data-testid="team-day-column-color" className={`absolute inset-x-0 top-0 h-1 ${column.headerBgClass}`} />
      <div className="flex min-w-0 items-start gap-2">
        <span
          aria-hidden="true"
          data-testid="team-day-column-avatar"
          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${column.headerBgClass} ${column.headerTextClass}`}
        >
          {practitionerInitials(column.name)}
        </span>
        <div className="min-w-0 flex-1 text-[11px] leading-tight">
          <div data-testid="team-day-column-name" title={column.name}
            className="line-clamp-2 break-words text-sm font-semibold leading-tight">{column.name}</div>
          <div data-testid="team-day-column-hours" data-hours-source={column.active && own !== null ? column.hours.source : ""}
            className="mt-0.5 font-medium text-fg-muted">{hours}</div>
          {studioHours && (
            <div data-testid="team-day-column-hours-source" className="font-medium text-fg-muted">Studio hours</div>
          )}
          {column.bookingFollowsStudioHours && (
            <div data-testid="team-day-booking-note" className="text-fg-muted">
              Booking follows studio hours
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function displayNameOf(client: { name: string; preferred_name: string | null } | undefined): string | undefined {
  return client ? clientDisplayName(client) : undefined;
}
