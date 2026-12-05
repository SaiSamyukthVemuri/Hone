import { practitionerHoursOn } from "@/lib/booking/practitioner-hours";
import {
  getClientsForStudio,
  getPractitionersForStudio,
  requirePractitionerWithStudio,
} from "@/lib/supabase/queries";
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
import { PractitionerWeek } from "./PractitionerWeek";
import { DayColumn } from "./DayColumn";
import { resolveCalendarDayAvailability, resolvePractitionerDayAvailability } from "@/lib/calendar/day-availability";
import { buildCalendarReturnParams } from "./calendar-return";
// Grid constants + formatters MUST come from plain (non-"use client")
// modules. Importing them from the "use client" DayColumn turned them
// into client-reference proxies in this Server Component, so the rail's
// `Array.from({ length: HOUR_END - HOUR_START })` produced 0 children
// and the time labels never rendered. See calendar-constants.ts.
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
import { hasDayView, isInitialCalendarEntry, isTeamCalendar } from "./initial-view";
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

type Search = Promise<{
  rebookPeriod?: string;
  layout?: string;
  find?: string;
  week?: string;
  view?: string;
  month?: string;
  // Mobile day view: the selected day. Anchors the loaded week to the week
  // containing that day; desktop still renders that whole week unchanged.
  day?: string;
  // HON-48 sidebar: the practitioner selection (view-only; lib/calendar/practitioner-selection.ts).
  people?: string;
  rebook?: string;
}>;

function findTimeServices(services: Service[]) {
  return services.map(({ id, name, default_duration_minutes }) => ({ id, name, default_duration_minutes }));
}

function parseView(raw: string | undefined): "day" | "week" | "month" {
  return raw === "month" ? "month" : raw === "day" ? "day" : "week";
}

const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Search;
}) {
  // Measurement only (perf/route-timing-baseline).
  const { practitioner, studio } = await timed("calendar.identity", () =>
    requirePractitionerWithStudio(),
  );
  const timeFormat = resolveTimeFormat(studio); // 0109: 12h/24h display pref
  const isOwner = practitioner.role === "owner"; // PR C: owner-only block editing
  // Owner-only link to the practitioner-assignment review, hidden for a solo owner with nothing to review (see review-link.ts).
  // Started HERE and awaited only where the toolbar is drawn (V-1b option A): the check overlaps the week/month/day loads instead of
  // preceding them, so the Calendar's first byte no longer waits for it. A thrown read fails toward SHOWING, like the helper itself.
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

  // HON-48 (Sam decision 17): a team studio opens on the Day view; the rule and
  // its reasons are in ./initial-view.ts. Only an entry with no calendar
  // parameter is affected, so every explicit link keeps its meaning.
  if (isInitialCalendarEntry(params) && studio.practitioner_capacity_enabled === true) {
    const active = await getPractitionersForStudio(studio.id);
    if (isTeamCalendar(true, active)) view = "day";
  }

  // The week view continues to default to the current week unless a
  // ?week= is provided. The month view is gated on `view === "month"`
  // and uses its own ?month= anchor; the two states are independent
  // so a week-tab click never resets a month anchor and vice versa.
  if (view === "day") {
    return renderTeamDayView({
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
      // Pass the same week anchor through so the Week tab in the
      // header carries the practitioner's last week context (or
      // defaults to today when missing).
      lastWeekParam: params.week,
      rebookId: params.rebook,
      peopleParam: params.people,
      isOwner,
      ownFirstId: isOwner ? null : practitioner.id,
      viewerId: practitioner.id,
      reviewAssignmentsHref,
    });
  }

  // Anchor the loaded week. A ?day= (from the mobile day view) wins and loads
  // the week CONTAINING that day; existing ?week= links are unchanged; else the
  // current week. Desktop always renders the resolved 7-day week either way.
  const weekStartParam = params.day ?? params.week ?? startOfWeek(today);
  const weekStart = startOfWeek(weekStartParam);
  const weekEnd = addDays(weekStart, 6);
  // Mobile day view's initial selected day: the ?day= if present, else today
  // when it's in the loaded week, else the week's first day.
  const initialSelectedDate =
    params.day ?? (today >= weekStart && today <= weekEnd ? today : weekStart);

  // The same range the change probe fingerprints (lib/calendar/calendar-load-range.ts), so the two cannot disagree.
  const { startUtc, endUtc } = calendarLoadRange("week", weekStart, studio.timezone);

  // Week-view domain window. Bracketed rather than wrapped so the parallel
  // wave below keeps its exact shape and indentation — this PR measures the
  // calendar, it does not restructure it.
  const domain = startPerfSpan("calendar.domain");
  const [
    appointments,
    blockouts,
    timedBlocks,
    recurringOccurrences,
    services,
    clients,
    availabilityDefaults,
    availabilityOverrides,
    activePractitioners,
    boundaryCrossers,
  ] = await Promise.all([
    getAppointmentsForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getBlockouts(studio.id),
    getTimedBlocksForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getRecurringBreakOccurrencesForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    getActiveServices(studio.id),
    getClientsForStudio(studio.id),
    // Studio-scoped availability rows for the calendar's neutral tint,
    // projected by effective scope below; never feeds booking math.
    getAvailabilityDefaults(studio.id),
    // Read-only per-date availability overrides for the visible week,
    // used with weekday defaults to resolve common hours without collapsing
    // different practitioner schedules into one studio-wide state.
    getOverridesForRange(studio.id, weekStart, weekEnd),
    // Loaded for every studio: the Day tab needs the active count even with capacity off.
    getPractitionersForStudio(studio.id),
    // Time insights only: appointments that began before the period and run into it (same read,
    // same scope as the view; never drawn).
    getBoundaryCrossingAppointments(studio.id, startUtc),
  ]);
  domain.end();
  // HON-48: what THIS render was drawn from, so the screen can ask the server whether it changed instead of refreshing on a
  // timer. Computed from the rows just loaded (no extra read), before any selection or filtering narrows them.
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

  // Sidebar selection: view-only. It narrows which already-loaded appointments are DRAWN; the
  // availability, blocks and every action below are untouched.
  const sidebar = buildSidebarModel(activePractitioners, params.people);
  const visibleAppointments = filterBySelection(appointments, sidebar.selection);
  const insights = buildTimeInsights({
    appointments: [...appointments, ...boundaryCrossers],
    period: insightPeriod(startUtc, endUtc),
    selection: sidebar.selection,
    periodLabel: weekRangeLabel(weekStart, weekEnd),
    practitioners: sidebar.practitioners,
  });

  // This combined view may show shared hours, never one arbitrary person's
  // row. A date with different effective schedules stays neutral and keeps
  // recurring breaks visible. No booking query/authority is changed.
  const availabilityForDate = (date: string, dayOfWeek: number) => resolveCalendarDayAvailability({
    date, dayOfWeek, defaults: availabilityDefaults, overrides: availabilityOverrides,
    // 0417: the shared tint compares each practitioner's OWN hours whenever they
    // apply (capacity OR the owner's practitioner-hours switch).
    capacityEnabled: practitionerHoursOn(studio),
    activePractitionerIds: (practitionerHoursOn(studio) ? activePractitioners : []).map((p) => p.id),
  });
  function isClosedDate(date: string, dow: number): boolean {
    return availabilityForDate(date, dow).closedDay;
  }

  // The drawer only needs the small subset used for search + display. We
  // strip out timestamps, intake fields, and notes so the RSC payload sent
  // to the client tree stays compact even on studios with many clients.
  const drawerClients = clients.map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    phone: c.phone,
    pronouns: c.pronouns,
  }));

  // BLOCK-SCOPE F3: who each block closes time for, under capacity only.
  const blockScopeNames = blockScopeNamesFor(studio.practitioner_capacity_enabled === true, activePractitioners);

  const prevWeek = addDays(weekStart, -7);
  const nextWeek = addDays(weekStart, 7);

  // Return context for appointment-detail links: send the practitioner back to
  // THIS week view/date when they return from an appointment (not today).
  const returnTo = buildCalendarReturnParams({ view: "week", week: weekStart });

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  // Group appointments by their local date in the studio timezone.
  const byDate = new Map<string, AppointmentWithPractitionerColor[]>();
  for (const a of visibleAppointments) {
    // Show confirmed, completed, and no-show appointments on the grid.
    // Only cancelled appointments are hidden (their slot is freed). Previously
    // every non-confirmed status was dropped, which made completed and
    // no-show appointments disappear from the calendar. Display-only: slot
    // availability still gates on confirmed via the booking engine.
    if (a.status === "cancelled") continue;
    const localDate = localDateString(new Date(a.starts_at), studio.timezone);
    const arr = byDate.get(localDate) ?? [];
    arr.push(a);
    byDate.set(localDate, arr);
  }

  // Map each blocked date to its blockout reason (first blockout covering the
  // date wins) so the week overlay can show the reason instead of bare
  // "Blocked". Presence in the map = blocked; the value may be null (no reason).
  const blockoutReasonByDate = new Map<string, string | null>();
  for (const b of blockouts) {
    for (let d = b.starts_on; d <= b.ends_on; d = addDays(d, 1)) {
      if (!blockoutReasonByDate.has(d)) blockoutReasonByDate.set(d, b.reason);
    }
  }

  // Group timed blocks by their local date in studio tz, same as
  // appointments. A block straddling local midnight is rendered on
  // its starting day.
  const timedBlocksByDate = new Map<string, StudioTimedBlock[]>();
  for (const tb of liveScopedRows(studio.practitioner_capacity_enabled === true, timedBlocks)) {
    const localDate = localDateString(new Date(tb.starts_at), studio.timezone);
    const arr = timedBlocksByDate.get(localDate) ?? [];
    arr.push(tb);
    timedBlocksByDate.set(localDate, arr);
  }

  // Same grouping for recurring break occurrences.
  const recurringByDate = new Map<string, RecurringBreakOccurrenceWithRule[]>();
  for (const occ of liveScopedRows(studio.practitioner_capacity_enabled === true, recurringOccurrences)) {
    const localDate = localDateString(new Date(occ.starts_at), studio.timezone);
    const arr = recurringByDate.get(localDate) ?? [];
    arr.push(occ);
    recurringByDate.set(localDate, arr);
  }

  // Per-day slices of the SAME loaded week data for the mobile day view, no
  // new query, no divergent status/tz rules (identical maps the desktop grid
  // uses). Passed as plain JSON to the client CalendarMobileDayView.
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

  const rebookSource = await getCalendarRebookSource(studio.id, params.rebook);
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
        rebookId: params.rebook, rebook: rebookSource, clientName: drawerClients.find((c) => c.id === rebookSource?.clientId)?.name }}
    >
    <div className="flex flex-col gap-6">
      {/* Google/Apple-style toolbar. Week-scoped step nav (Today/‹/›) is
          desktop-only: on mobile the PR #380 day view owns day navigation, so
          these week controls would be redundant. */}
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
      />
      <CalendarOpeningBooking date={initialSelectedDate} clientId={rebookSource?.clientId} clients={drawerClients}
        services={services} studioTimezone={studio.timezone} timeFormat={timeFormat} isOwner={isOwner}
        capacityEnabled={studio.practitioner_capacity_enabled === true} viewer={{id: practitioner.id, name: practitioner.display_name}} />
      {/* Only the By practitioner week, which has no time grid. The time grid has its own date-aware Block time (the drag on a
          desktop, the "+" on a phone, which follows the day chosen there); a button here would keep the day the page loaded on. */}
      <CalendarBlockTime key={initialSelectedDate} showTrigger={byPractitioner} date={initialSelectedDate} studioTimezone={studio.timezone} blockScopeNames={blockScopeNames} isOwner={isOwner} currentPractitionerId={practitioner.id} currentPractitionerName={practitioner.display_name} />
      {multiPersonWeek && <nav aria-label="Week layout" className="flex w-fit gap-1 rounded-lg bg-neutral-100 p-1 text-sm">
        {[{ label: "By practitioner", grid: false }, { label: "Time grid", grid: true }].map(({ label, grid }) => {
          const query = new URLSearchParams({ view: "week", day: initialSelectedDate });
          if (grid) query.set("layout", "grid");
          if (params.rebook) query.set("rebook", params.rebook);
          if (params.find) query.set("find", params.find);
          return <PendingLink key={label} href={withSelection(`/calendar?${query}`, sidebar.param)} aria-current={grid !== byPractitioner ? "page" : undefined}
            pendingLabel={`Opening ${label}…`} className="rounded-md px-3 py-1.5 aria-[current=page]:bg-white aria-[current=page]:font-semibold aria-[current=page]:shadow-sm">{label}</PendingLink>;
        })}
      </nav>}
      {days.some((date, dow) => availabilityForDate(date, dow).hoursVary) && (
        <p className="text-sm text-neutral-600">
          Hours vary by practitioner. Check availability for the practitioner you select when booking.
        </p>
      )}

      {/* Layout (PR B): the calendar body scrolls INTERNALLY: the grid is a
          fixed 1020px, so without a height bound it forced the whole page to
          scroll. max-h + overflow-y-auto keeps it within the viewport; the
          day-of-week header stays sticky at the top and the time rail stays
          sticky at the left (so hour labels remain visible while scrolling
          across days on mobile). Drag/positioning math is viewport-relative
          (getBoundingClientRect) and unaffected. */}
      {/* Mobile primary surface (PR: mobile calendar redesign): a single-day
          vertical timeline. Replaces the sideways-scrollable 7-day grid on
          small screens. Reuses the same loaded week data + the existing
          drawers. Self-gates with md:hidden. */}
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
        services={services}
        returnTo={returnTo}
        blockScopeNames={blockScopeNames}
        selectionParam={sidebar.param}
        timeGrid={explicitTimeGrid}
      />

      {/* Desktop/tablet keep the existing week grid, untouched, at md+. */}
      {/* PR B: desktop week body = ONE clean vertical scroll. The columns are
          minmax(0,1fr) so they always flex to fit the container width, no
          horizontal scroll and no min-width forcing on desktop. Sticky day
          header + sticky time rail + the 1px=1min positioning math are
          unchanged. */}
      <CalendarScrollArea period={weekStart} firstHour={firstVisibleHour(mobileDays, studio.timezone)} className="hidden max-h-[calc(100dvh-13rem)] overflow-y-auto rounded-xl border border-neutral-200 bg-white shadow-sm md:block dark:border-neutral-800 dark:bg-neutral-950">
        <div>
          <div className="sticky top-0 z-20 grid grid-cols-[60px_repeat(7,_minmax(0,1fr))] border-b border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900">
            <div className="sticky left-0 z-30 border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900" />
            {days.map((date, i) => {
              const isToday = date === today;
              return (
                <div
                  key={date}
                  // Test hook for the Sunday-start invariant. The weekday
                  // label is rendered from the COLUMN INDEX (`weekdayLabel(i)`)
                  // while the column's data comes from `date`, so the two only
                  // agree while days[0] is a Sunday. Exposing the date beside
                  // the label lets the browser assert that agreement directly,
                  // instead of trusting a header that would keep saying "Sun"
                  // even if the underlying week started on a Monday.
                  data-testid="week-day-header"
                  data-date={date}
                  className={
                    "border-l border-neutral-300 px-3 py-2.5 dark:border-neutral-700" +
                    // Today's header cell: PR #194 (Chloe iPad feedback)
                    // strengthened the tint and added a top accent bar
                    // so the current day is unmistakable on washed-out
                    // tablet screens. Still calm: one band, no badge.
                    (isToday
                      ? " border-t-[3px] border-t-sky-600 bg-sky-200 dark:border-t-sky-400 dark:bg-sky-900/60"
                      : "")
                  }
                >
                  {/* Two-line Google/Fresha header: weekday over date.
                      Today gets a subtle text accent + faint sky tint, no
                      ring, no badge, no extra height. */}
                  <div
                    className={
                      "text-[11px] uppercase tracking-wide " +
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

          {/* Body grid. Time rail uses the calendar's OWN positioning
              model: a relative, explicit-height column with each hour
              label absolutely positioned at its top offset, exactly how
              DayColumn places its grid lines and event cards. The earlier
              flow-based rail (block cells relying on grid-row stretch)
              rendered blank in production three times despite correct
              markup; absolute positioning removes the dependency on
              grid-row stretch entirely. Row math is unchanged:
              top = (h - HOUR_START) * 2 * ROW_HEIGHT_PX lines each label
              up with the DayColumn hour boundaries. */}
          <div className="grid grid-cols-[60px_repeat(7,_minmax(0,1fr))]">
            {/* Time rail: sticky-left so hour labels stay visible while
                scrolling across days on mobile. `sticky` (not `relative`) still
                establishes the positioning context the absolute hour labels
                rely on, so their top offsets are unchanged. z-30 keeps the rail
                above day-column cards (z-5/6) + now-line (z-20) as columns
                scroll under it. */}
            <div
              className="sticky left-0 z-30 border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
              style={{ height: GRID_HEIGHT }}
            >
              {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i).map(
                (h) => (
                  <div
                    key={h}
                    style={{
                      top: (h - HOUR_START) * 2 * ROW_HEIGHT_PX,
                      height: 2 * ROW_HEIGHT_PX,
                    }}
                    className="absolute inset-x-0 border-b border-neutral-200 px-2 pt-1 text-right text-[11px] font-semibold uppercase tracking-wider text-neutral-700 dark:border-neutral-800 dark:text-neutral-200"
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
                services={services}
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
    </div>
    </CalendarSidebar>
  );
}

// -----------------------------------------------------------------
// Month view path.
// -----------------------------------------------------------------
// Separate render function so the week-view code above stays a
// straight-line render that mirrors the pre-PR shape. The month
// view shares the same auth / studio resolution as the week view
// (already done in the caller) but loads a different appointment
// range and uses its own grouping helper.
//
// Closed-day resolution uses the SAME scope projection as the week view;
// different effective schedules never imply a shared closed day. The
// month view only renders the closed pill in-month so spillover
// days don't get a distracting bottom-right "Closed" tag.

async function renderMonthView(opts: {
  rebook: DashboardRebook | null;
  studio: { id: string; timezone: string; practitioner_capacity_enabled?: boolean };
  timeFormat: TimeFormat;
  today: string;
  monthParam: string | undefined;
  dayParam: string | undefined;
  lastWeekParam: string | undefined;
  peopleParam: string | undefined;
  rebookId?: string;
  isOwner: boolean;
  /** The viewer's practitioner id when a first visit should open on their own column (null for an owner). */
  ownFirstId: string | null;
  /** The viewer's practitioner id (an owner has one too): scopes the stored selection to the viewer. */
  viewerId: string;
  reviewAssignmentsHref: Promise<string | undefined>;
}) {
  const { rebook, studio, timeFormat, today, monthParam, lastWeekParam, peopleParam, isOwner, ownFirstId, viewerId, reviewAssignmentsHref } = opts;
  const monthAnchor = firstOfMonthString(monthParam ?? today);
  const monthEnd = firstOfNextMonthString(monthAnchor);
  const requestedDay = opts.dayParam;
  const initialDay = today >= monthAnchor && today < monthEnd ? today : monthAnchor;
  const selectedDate = requestedDay && DATE_PARAM_RE.test(requestedDay) &&
    requestedDay >= monthAnchor && requestedDay <= addDays(monthEnd, -1) ? requestedDay : initialDay;
  const prevMonth = firstOfPreviousMonthString(monthAnchor);
  const nextMonth = firstOfNextMonthString(monthAnchor);

  // Visible appointment range: the 42-cell grid usually spans from a
  // Sunday in the previous month to a Saturday in the next month. We
  // load appointments for the whole month (not the spillover days)
  // because the month view's main job is to surface "what's on this
  // month"; the spillover days are shown for orientation and only
  // get appointments when they happen to also be in the studio month
  // we loaded. This is intentional; spillover counts come from the
  // month load itself when applicable, not from extra queries.
  const { startUtc, endUtc } = calendarLoadRange("month", monthAnchor, studio.timezone);

  // Month-view domain window. Same span name as the week view: the two paths
  // are mutually exclusive, so one request records exactly one of them.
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
  ] = await Promise.all([
    getAppointmentsForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    getAvailabilityDefaults(studio.id),
    // Read-only per-date overrides for the month so the muted
    // "Closed" tint resolves the same way the week view does.
    getOverridesForRange(studio.id, monthAnchor, monthEnd),
    // Blocked-time sources for the month, same as the week view, so the
    // month grid shows blocked-time indicators (Chloe pilot feedback).
    getBlockouts(studio.id),
    getTimedBlocksForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getRecurringBreakOccurrencesForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    // Loaded for every studio: the Day tab needs the active count even with capacity off.
    getPractitionersForStudio(studio.id),
    getActiveServices(studio.id),
    // Time insights only: appointments that began before the period and run into it (same read,
    // same scope as the view; never drawn).
    getBoundaryCrossingAppointments(studio.id, startUtc),
  ]);
  domain.end();
  // HON-48: what THIS render was drawn from, so the screen can ask the server whether it changed instead of refreshing on a
  // timer. Computed from the rows just loaded (no extra read), before any selection or filtering narrows them.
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

  // Sidebar selection: view-only, narrows the chips drawn (blocked time and closures still show).
  const sidebar = buildSidebarModel(activePractitioners, peopleParam);
  const visibleAppointments = filterBySelection(appointments, sidebar.selection);
  // The calendar month ONLY: the grid's spill-over days belong to the neighbouring months.
  const insights = buildTimeInsights({
    appointments: [...appointments, ...boundaryCrossers],
    period: insightPeriod(startUtc, endUtc),
    selection: sidebar.selection,
    periodLabel: monthYearLabel(monthAnchor),
    practitioners: sidebar.practitioners,
  });

  const availabilityForDate = (dateStr: string) => {
    // Sunday-start dow consistent with the week view's mapping.
    const [y, m, d] = dateStr.split("-").map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return resolveCalendarDayAvailability({
      date: dateStr, dayOfWeek: dow, defaults: availabilityDefaults, overrides: availabilityOverrides,
      capacityEnabled: practitionerHoursOn(studio),
      activePractitionerIds: (practitionerHoursOn(studio) ? activePractitioners : []).map((p) => p.id),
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
        rebookId: opts.rebookId, rebook: await getCalendarRebookSource(studio.id, opts.rebookId) }}
    >
    <div className="flex flex-col gap-6">
      {/* Same Google/Apple-style toolbar as the week view, for coherent
          switching. Month step nav stays visible on all sizes (mobile month
          has no separate day-nav). */}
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
      />
      {Array.from({ length: 31 }, (_, i) => addDays(monthAnchor, i))
        .filter((date) => date < monthEnd).some((date) => availabilityForDate(date).hoursVary) && (
        <p className="text-sm text-neutral-600">
          Hours vary by practitioner. Check availability for the practitioner you select when booking.
        </p>
      )}

      <CalendarBlockTime date={selectedDate} studioTimezone={studio.timezone} isOwner={isOwner} currentPractitionerId={viewerId}
        blockScopeNames={blockScopeNamesFor(studio.practitioner_capacity_enabled === true, activePractitioners)}
        currentPractitionerName={activePractitioners.find(p => p.id === viewerId)?.display_name?.trim() || "Practitioner"} />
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

    </div>
    </CalendarSidebar>
  );
}

// -----------------------------------------------------------------
// Team day view path (HON-48).
// -----------------------------------------------------------------
// One column per working practitioner for one studio-local date, each under a
// header bar in that practitioner's colour. It runs the SAME studio-scoped
// reads as the week view over a one-day window, so it shows exactly the
// schedules the week view already shows this viewer, no more. Each column is
// the week grid's own DayColumn fed that practitioner's appointments, their
// own and studio-wide blocks and breaks, and their own hours, so off-hours,
// breaks and blocks grey in their own column and no-shows keep the styling
// #1082/#1088 shipped. A studio that is not a team calendar is sent to the
// week view for the same date.

async function renderTeamDayView(opts: {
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

  const domain = startPerfSpan("calendar.domain");
  const [
    appointments,
    blockouts,
    timedBlocks,
    recurringOccurrences,
    services,
    clients,
    availabilityDefaults,
    availabilityOverrides,
    activePractitioners,
    boundaryCrossers,
  ] = await Promise.all([
    getAppointmentsForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getBlockouts(studio.id),
    getTimedBlocksForRange(studio.id, startUtc.toISOString(), endUtc.toISOString()),
    getRecurringBreakOccurrencesForRange(
      studio.id,
      startUtc.toISOString(),
      endUtc.toISOString(),
    ),
    getActiveServices(studio.id),
    getClientsForStudio(studio.id),
    getAvailabilityDefaults(studio.id),
    getOverridesForRange(studio.id, date, date),
    getPractitionersForStudio(studio.id),
    // Time insights only: appointments that began before the period and run into it (same read,
    // same scope as the view; never drawn).
    getBoundaryCrossingAppointments(studio.id, startUtc),
  ]);
  domain.end();
  // HON-48: what THIS render was drawn from, so the screen can ask the server whether it changed instead of refreshing on a
  // timer. Computed from the rows just loaded (no extra read), before any selection or filtering narrows them.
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

  // Sidebar selection: view-only. Columns exist only for the selected practitioners; everyone
  // selected is the unchanged day (former-practitioner and unassigned columns included).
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
    hoursEnabled: practitionerHoursOn(studio),
  });

  const blockout = blockouts.find((b) => b.starts_on <= date && date <= b.ends_on) ?? null;
  const drawerClients = clients.map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    phone: c.phone,
    pronouns: c.pronouns,
  }));
  const returnTo = buildCalendarReturnParams({ view: "day", day: date });
  // A studio-wide block sits in EVERY column labelled "All practitioners"; a
  // scoped one sits only in its own column (lib/calendar/team-day.ts).
  const blockScopeNames = blockScopeNamesFor(capacityEnabled, activePractitioners);
  const gridColumns = teamDayGridTemplate(columns.length);

  const rebookSource = await getCalendarRebookSource(studio.id, opts.rebookId);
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
        rebookId: opts.rebookId, rebook: rebookSource, clientName: drawerClients.find((c) => c.id === rebookSource?.clientId)?.name }}
    >
    <div className="flex flex-col gap-6">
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
      />
      <CalendarOpeningBooking date={date} clientId={rebookSource?.clientId} clients={drawerClients}
        services={services} studioTimezone={studio.timezone} timeFormat={timeFormat} isOwner={isOwner}
        capacityEnabled={capacityEnabled} viewer={{id: practitioner.id, name: practitioner.display_name}} />
      <CalendarBlockTime date={date} studioTimezone={studio.timezone} blockScopeNames={blockScopeNames} isOwner={isOwner}
        currentPractitionerId={practitioner.id} currentPractitionerName={practitioner.display_name} />
      {notWorking.length > 0 && (
        <p data-testid="team-day-not-working" className="text-sm text-neutral-600 dark:text-neutral-400">
          Not working today: {notWorking.map((p) => p.name).join(", ")}
        </p>
      )}

      {/* One scroll box in both directions: practitioner columns keep a
          readable minimum width, so on a phone the columns scroll sideways
          inside the box (never the page) under a sticky header row and a
          sticky time rail. Positioning is the week grid's 1px = 1min. */}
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
            className="sticky top-0 z-20 grid border-b border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900"
            style={{ gridTemplateColumns: gridColumns }}
          >
            <div className="sticky left-0 z-30 border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900" />
            {columns.map((c) => (
              <TeamDayColumnHeader key={c.practitionerId ?? "unassigned"} column={c} timeFormat={timeFormat} />
            ))}
          </div>
          <div className="grid" style={{ gridTemplateColumns: gridColumns }}>
            {/* z-[15]: above the z-10 cards it slides over sideways, below the
                z-20 header row. The header row is its own stacking context, so
                its corner cell's z-30 counts only inside that row; a z-30 rail
                outranked the whole row and painted the hour scrolled under the
                header (6 AM) over the corner cell (HON-48 follow-up). */}
            <div
              className="sticky left-0 z-[15] border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
              style={{ height: GRID_HEIGHT }}
            >
              {Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i).map(
                (h) => (
                  <div
                    key={h}
                    style={{
                      top: (h - HOUR_START) * 2 * ROW_HEIGHT_PX,
                      height: 2 * ROW_HEIGHT_PX,
                    }}
                    className="absolute inset-x-0 border-b border-neutral-200 px-2 pt-1 text-right text-[11px] font-semibold uppercase tracking-wider text-neutral-700 dark:border-neutral-800 dark:text-neutral-200"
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
                  services={services}
                  isToday={date === today}
                  availability={c.availability}
                  closedDay={c.closedDay}
                  returnTo={returnTo}
                  blockScopeNames={blockScopeNames}
                  teamColumn={{
                    practitionerId: c.practitionerId,
                    name: c.name,
                    // The practitioner's own colour marks their OWN working hours in the column
                    // body (HON-48, Sam 4 Dec); the neutral tint keeps the window booking uses.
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
                    // Owners book anyone active, a member only themselves, capacity on or off.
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

      <p className="hidden text-xs text-neutral-500 md:block">
        Click an empty time in a practitioner&apos;s column to book them, or drag
        to choose a duration. Click an appointment for details.
      </p>
    </div>
    </CalendarSidebar>
  );
}

// Everything unchecked: say so, never silently show everyone.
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

// The practitioner's colour lives on the header bar, with the name always
// printed on it, so colour is never the only way to tell columns apart.
function TeamDayColumnHeader({
  column,
  timeFormat,
}: {
  column: TeamDayColumn;
  timeFormat: TimeFormat;
}) {
  // HON-48 (Sam, 4 Dec): the practitioner's OWN hours, capacity on or off. A
  // column with no personal row shows the studio's hours and says so; where
  // booking follows the studio's hours instead (capacity off, retained personal
  // rows), a second line says that, so the header never promises a window
  // booking does not use (DESIGN LAW 8).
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
      className={`min-w-0 border-l border-neutral-300 px-3 py-2 dark:border-neutral-700 ${column.headerBgClass} ${column.headerTextClass}`}
    >
      {/* HON-48 follow-up (Sam, 4 Dec): five columns share the box at a 12rem
          minimum, so nothing here is cut with an ellipsis. The name wraps to two
          lines (its title carries it too), and "Studio hours" and the booking
          note each take their own line, so a column is never told apart by its
          initials alone. */}
      <div className="flex min-w-0 items-start gap-2">
        <span
          aria-hidden="true"
          data-testid="team-day-column-avatar"
          className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/25 text-[11px] font-semibold"
        >
          {practitionerInitials(column.name)}
        </span>
        <div className="min-w-0 flex-1 text-[11px] leading-tight">
          <div data-testid="team-day-column-name" title={column.name}
            className="line-clamp-2 break-words text-sm font-semibold leading-tight">{column.name}</div>
          <div data-testid="team-day-column-hours" data-hours-source={column.active && own !== null ? column.hours.source : ""}
            className="mt-0.5 font-medium opacity-90">{hours}</div>
          {studioHours && (
            <div data-testid="team-day-column-hours-source" className="font-medium opacity-90">Studio hours</div>
          )}
          {column.bookingFollowsStudioHours && (
            <div data-testid="team-day-booking-note" className="opacity-90">
              Booking follows studio hours
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
