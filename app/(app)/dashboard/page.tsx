import { loadBadges } from "@/lib/insurance/server";
import { InsuranceNotice } from "@/components/insurance/notice";
import { StaffWelcome } from "@/components/onboarding/staff-welcome";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { SummaryStrip } from "./summary-strip";
import { dashboardRebookCalendarHref } from "@/lib/calendar/dashboard-rebook";
import { chosenName } from "@/lib/onboarding/starter-names";
import { getNextVisitsForRoster } from "@/lib/dashboard/next-visit-for-roster";
import { computeTimeInsights, formatInsightHours, insightPeriod } from "@/lib/calendar/time-insights";
import { getBoundaryCrossingAppointments } from "@/lib/calendar/boundary-appointments";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { cx } from "@/components/ui/control-base";
import { PendingLink } from "@/components/pending-link";
import { createClient } from "@/lib/supabase/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import {
  getAppointmentPaymentStates,
  appointmentPartPaid,
  isBilledVisit,
  refundReviewedNote,
  type AppointmentPaymentState,
} from "@/lib/billing/appointment-payment-state";
import { timed } from "@/lib/observability/perf-timing";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import {
  getActiveServices,
} from "@/lib/booking/queries";
import { getPinnedNotesByClient } from "@/lib/client-pinned-notes/queries";
import {
  canNavigateNext,
  canNavigatePrevious,
  calendarHrefForDashboardDay,
  dashboardDayHref,
  dayHeading,
  daySubLabel,
  shortDayLabel,
  emptyDayMessage,
  isViewingToday as isViewingTodayFn,
  nextDay,
  previousDay,
  resolveSelectedDay,
} from "@/lib/dashboard/day-navigation";
import { getClientBirthdaysForMonth } from "@/lib/clients/birthday-queries";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import {
  addDays,
  localTimeString12h,
  resolveTimeFormat,
  todayInTz,
  utcInstantFromLocal,
} from "@/lib/booking/tz";
import {
  getNewClientReadiness,
  type NewClientReadiness,
} from "@/lib/booking/new-client-readiness";
import {
  SecondaryStack,
  NeedsAttentionSection,
  NeedsAttentionSkeleton,
  SetupReminders,
  SecondaryStackSkeleton,
  AttentionCount,
  loadAttentionCount,
} from "./secondary-stack";
import {
  getPracticeDashboardMetrics,
  getProcedureActionMetrics,
} from "@/lib/dashboard/practice-metrics";
import { withDisplayNamesOnDetailGaps } from "@/lib/dashboard/client-display-names";
import { getPersonalChartedWithin24h } from "@/lib/dashboard/personal-charting";
import { getClientIdsWithUpcomingVisits } from "@/lib/dashboard/upcoming-visit-clients";
import { CHECK_UNAVAILABLE } from "@/lib/dashboard/needs-attention-model";
import { getIntakesAwaitingReview } from "@/lib/dashboard/intakes-awaiting-review";
import {
  loadStaffManagedClinicChecked,
  STAFF_MANAGED_UNKNOWN,
} from "@/lib/dashboard/staff-managed";
import {
  isReportingPeriod,
  type ReportingPeriod,
} from "@/lib/booking/reporting-period";
import {
} from "@/lib/dashboard/next-action";
import {
  getBeforeTodayPreviews,
  type BeforeTodayPreview,
} from "@/lib/dashboard/before-today-previews";
import { loadLastChartedTreatmentsForClients } from "@/lib/sessions/last-treatment-loader";
import {
  buildAppointmentPrepMemory,
  prepMemoryInputFromTreatment,
} from "@/lib/sessions/appointment-prep-memory";
import {
  toDashboardPrepSummary,
  type DashboardPrepSummary,
} from "@/lib/dashboard/dashboard-prep-summary";
import {
  buildTodayWorkflow,
  todayWorkflowByAppointment,
  type TodayCharting,
  todayChartingState,
  type TodayIntake,
  type TodayWorkflowInput,
} from "@/lib/dashboard/today-workflow";
import { memorySourceLabels } from "@/lib/dashboard/memory-source-labels";
import {
  selectCurrentIntakeByClient,
  type TodayIntakeRow,
} from "@/lib/dashboard/today-intake";
import { OwnerTiles, PractitionerTiles } from "./dashboard-tiles";
import { ProjectedRevenueRow } from "./projected-revenue-row";
import { loadClientsWithNoNextBooking } from "@/lib/dashboard/no-next-visit";
import { loadOpenTime } from "@/lib/dashboard/open-time";
import { loadDaysAhead } from "@/lib/dashboard/tile-figures";
import { UnfinishedVisitsNote } from "./unfinished-visits-note";
import { endOfDayHref } from "@/lib/closeout/end-of-day-model";
import { hasMultipleActivePractitioners } from "./has-multiple-active-practitioners";
import { RosterScopeToggle } from "./roster-scope-toggle";
import {
  practitionerFilterForScope,
  resolveRosterScope,
  rosterInsightSelection,
  rosterScopeHrefs,
  rosterScopeParam,
  rosterVisits,
} from "@/lib/dashboard/roster-scope";
import { countUnfinishedVisits, UNFINISHED_VIEW_ALL_HREF } from "@/lib/dashboard/unfinished-visits";
import { getMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import { currentAppointmentIds } from "@/lib/dashboard/current-appointment";
import { attentionCookieName, overviewCookieName, parseAttentionCollapsed, parseOverviewOpen } from "@/lib/dashboard/dashboard-choices";
import {
  loadCardOnFileForStudio,
  resolveCardOnFileStatus,
} from "@/lib/payment-methods/card-on-file";
import { immediateVisitPlans } from "@/lib/dashboard/immediate-visit-plans";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { getExpiringSterileItems } from "@/lib/record-keeping/queries";
import { checkDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { getGettingStartedSignals } from "@/lib/onboarding/getting-started";
import { buildOnboardingModel } from "@/lib/onboarding/steps";
import { getOnboardingSignals } from "@/lib/onboarding/signals";
import { getOnboardingRow, toPersisted } from "@/lib/onboarding/state";
import { OnboardingSurface } from "./onboarding/OnboardingSurface";
import type {
  AppointmentStatus,
  Client,
  ClientIntakeForm,
  Service,
} from "@/lib/types/database";
import type { TodayAppointment } from "./appointment-row";
import { Overview, OverviewPart, OverviewToggle } from "./overview";
import { AttentionPanel, DashboardPanels } from "./attention-collapse";
import { BirthdaysPlace, birthdaysInTime } from "./birthdays-row";
import { PanelScroller } from "./panel-scroller";
import { TodaySection } from "./today-section";
import { DashboardGreeting } from "./DashboardGreeting";
import { dbErrorCode } from "@/lib/logging/error-class";

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

const DAY_NAV_GROUP =
  "inline-flex items-stretch overflow-hidden rounded-md border border-neutral-300 dark:border-neutral-700";
const DAY_NAV_SEGMENT =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-3 text-sm hover:bg-neutral-50 dark:hover:bg-neutral-900";
const DAY_NAV_SEGMENT_DISABLED =
  "inline-flex min-h-[44px] min-w-[44px] cursor-default items-center justify-center px-3 text-sm text-neutral-400 dark:text-neutral-600";
const DAY_NAV_SEGMENT_CURRENT =
  "inline-flex min-h-[44px] cursor-default items-center px-3 text-sm bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100";
const DAY_NAV_WORD = "max-sm:sr-only lg:max-[87.5rem]:sr-only";
const DAY_NAV_DIVIDE = " border-l border-neutral-300 dark:border-neutral-700";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; day?: string | string[]; unpaid?: string; who?: string | string[]; setup?: string }>;
}) {
  const sp = await searchParams;
  const period: ReportingPeriod = isReportingPeriod(sp.period)
    ? sp.period
    : "week";
  const { practitioner, studio } = await timed("dashboard.identity", () => requirePractitionerWithStudio());
  const isOwner = practitioner.role === "owner";
  const rosterScope = resolveRosterScope(sp.who, { isOwner });
  const whoParam = rosterScopeParam(rosterScope, { isOwner });
  const supabase = await createClient();
  // Constraint: a read that only the overview shows starts only while the overview is open.
  const saved = await cookies();
  const overviewOpen = parseOverviewOpen(saved.get(overviewCookieName(practitioner.id))?.value);
  const attentionCollapsed = parseAttentionCollapsed(saved.get(attentionCookieName(practitioner.id))?.value);

  const renderNow = new Date();

  const todayLocal = todayInTz(studio.timezone);

  const selectedDayLocal = resolveSelectedDay(sp.day, todayLocal);
  const viewingToday = isViewingTodayFn(selectedDayLocal, todayLocal);
  const canGoBack = canNavigatePrevious(selectedDayLocal, todayLocal);
  const canGoForward = canNavigateNext(selectedDayLocal, todayLocal);

  const selectedDayEndLocal = addDays(selectedDayLocal, 1);
  const settleLater = <T,>(promise: Promise<T>): Promise<T> => {
    promise.catch(() => undefined);
    return promise;
  };

  const onboardingV2On = isOwner && studio.onboarding_v2_enabled === true;
  const onboardingPromise = settleLater(
    onboardingV2On
      ? (async () => {
          const [signals, row] = await Promise.all([
            getOnboardingSignals(studio),
            getOnboardingRow(studio.id),
          ]);
          const model = buildOnboardingModel(signals, toPersisted(row));

          const initialOpen = !model.isComplete && (!model.dismissed || sp.setup === "resume");
          return { model, initialOpen };
        })()
      : Promise.resolve(null),
  );
  const birthdays = settleLater(getClientBirthdaysForMonth(studio.id, Number(todayLocal.slice(5, 7))));
  const todayBirthdayIds = viewingToday ? birthdays.then(
    rows => new Set(rows.filter(row => row.day === Number(todayLocal.slice(8))).map(row => row.id)),
    () => new Set<string>(),
  ) : null;
  const insuranceBadges = loadBadges(studio.id, selectedDayLocal, selectedDayLocal);
  const attentionSourcesPromise = settleLater(
    timed("dashboard.attention-sources", () => Promise.all([
      getIntakesAwaitingReview(supabase, studio.id).catch(() => CHECK_UNAVAILABLE),
      countActiveServices(studio.id),
      isOwner ? loadPaymentStatus(supabase, studio.id) : Promise.resolve(null),
    ] as const)),
  );
  const bookingReadinessPromise = settleLater(
    isOwner
      ? timed("dashboard.readiness", () => getNewClientReadiness(studio))
      : Promise.resolve(null as NewClientReadiness | null),
  );
  const staffManagedReadPromise = settleLater(
    timed("dashboard.staff-managed", () => loadStaffManagedClinicChecked(supabase, studio.id)),
  );
  const staffManagedPromise = settleLater(
    staffManagedReadPromise.then((v) => (v === STAFF_MANAGED_UNKNOWN ? false : v)),
  );
  const practiceMetricsPromise = settleLater(
    isOwner && overviewOpen
      ? timed("dashboard.practice-metrics", () => getPracticeDashboardMetrics(studio.id, studio.timezone, period, {
          viewerIsOwner: true,
        }))
      : Promise.resolve(null),
  );
  const procedureActionsPromise = settleLater(
    (isOwner && overviewOpen
      ? practiceMetricsPromise.then((m) => m!.actions)
      : getProcedureActionMetrics(studio.id)
    ).then((actions) => withDisplayNamesOnDetailGaps(supabase, studio.id, actions)),
  );
  const upcomingVisitClientsPromise = settleLater(
    timed("dashboard.upcoming-clients", () => getClientIdsWithUpcomingVisits(supabase, studio.id, renderNow.toISOString())).catch(
      () => CHECK_UNAVAILABLE,
    ),
  );
  const personalChartingPromise = isOwner || !overviewOpen
    ? null
    : timed("dashboard.personal-charting", () => getPersonalChartedWithin24h(studio.id, practitioner.id, renderNow.toISOString())).catch(
        () => CHECK_UNAVAILABLE,
      );
  const tile = <T,>(read: Promise<T>): Promise<T | null> => read.catch(() => null);
  // Security: a practitioner's tiles read their own work only, whatever the roster switch says.
  const tilePractitionerId = isOwner ? practitionerFilterForScope(rosterScope, practitioner.id) : practitioner.id;
  const daysAheadPromise = overviewOpen ? tile(loadDaysAhead(practitioner, studio, rosterScope, renderNow)) : null;
  const unfinishedTilePromise = overviewOpen ? tile(countUnfinishedVisits(studio.id, renderNow.toISOString(), tilePractitionerId)) : null;
  const openTimePromise = isOwner && overviewOpen ? tile(loadOpenTime(practitioner, studio, rosterScope, renderNow)) : null;
  const noNextBookingPromise = isOwner && overviewOpen
    ? tile(loadClientsWithNoNextBooking(practitioner, studio.id, renderNow.toISOString(), tilePractitionerId).then((rows) => rows?.length ?? null))
    : null;
  const followUpAssistantPromise = settleLater(
    timed("dashboard.followups", () => getMissingRecordsAssistant(studio.id, renderNow.toISOString(), { practitionerId: practitionerFilterForScope(rosterScope, practitioner.id) })),
  );
  const expiringSuppliesPromise = settleLater(
    timed("dashboard.supplies", () => getExpiringSterileItems(studio.id, todayLocal)),
  );
  const disinfectantNoticesPromise = settleLater(
    timed("dashboard.disinfectants", () => checkDisinfectantNotices(supabase, studio.id, todayLocal)),
  );
  const gettingStartedSignalsPromise = settleLater(
    timed("dashboard.getting-started", () => getGettingStartedSignals(
      { id: studio.id, name: studio.name, slug: studio.slug },
      practitioner.display_name?.trim() || practitioner.email,
      { viewerIsOwner: isOwner },
    )),
  );

  const unpaidHrefs = (() => {
    const base = new URLSearchParams();
    base.set("period", period);
    if (selectedDayLocal !== todayLocal) base.set("day", selectedDayLocal);
    if (whoParam) base.set("who", whoParam);
    const recent = base.toString();
    base.set("unpaid", "all");
    return { all: `?${base.toString()}`, recent: recent === "" ? "?" : `?${recent}` };
  })();
  const needs = {
    studioId: studio.id,
    studioTimezone: studio.timezone,
    unpaidAll: sp.unpaid === "all",
    unpaidHrefs,
    attentionSources: attentionSourcesPromise,
    staffManaged: staffManagedPromise,
    procedureActions: procedureActionsPromise,
    upcomingVisitClients: upcomingVisitClientsPromise,
    followUpAssistant: followUpAssistantPromise,
    expiringSupplies: expiringSuppliesPromise,
    disinfectantNotices: disinfectantNoticesPromise,
    isOwner,
    todayLocal,
    practitionerId: practitionerFilterForScope(rosterScope, practitioner.id),
  };
  const attentionCountPromise = isOwner && overviewOpen ? tile(loadAttentionCount(needs)) : null;
  const tilePeople = tilePractitionerId ? `&people=${tilePractitionerId}` : "";
  const tileLinks = {
    clock: { now: renderNow, timezone: studio.timezone, timeFormat: resolveTimeFormat(studio) },
    todayHref: `${rosterScopeHrefs({ day: todayLocal, todayLocal, period, isOwner })[isOwner ? rosterScope : "mine"]}#appointments`,
    calendarHref: `/calendar?view=day&day=${todayLocal}${tilePeople}`,
  };

  const startUtc = utcInstantFromLocal(selectedDayLocal, "00:00", studio.timezone);
  const endUtc = utcInstantFromLocal(selectedDayEndLocal, "00:00", studio.timezone);

  const teamPromise = settleLater(hasMultipleActivePractitioners(studio.id));
  const boundaryRowsPromise = viewingToday || !overviewOpen
    ? null
    : timed("dashboard.boundary", () => getBoundaryCrossingAppointments(studio.id, startUtc)).catch(() => null);

  const { data: apptRows, error: apptErr } = await timed("dashboard.roster", () => readWithPreferredName((includePreferred) =>
    supabase
      .from("appointments")
      .select(
        `id, starts_at, ends_at, duration_minutes, status, client_id, client:clients(id, name, ${preferredNameColumn(includePreferred)}allergies, pronouns, email), service:services(id, name, modality), practitioner:practitioners!appointments_practitioner_same_studio_fk(id, display_name, color)`,
      )
      .eq("studio_id", studio.id)
      .gte("starts_at", startUtc.toISOString())
      .lt("starts_at", endUtc.toISOString())
      .order("starts_at", { ascending: true }),
  ));
  if (apptErr) {
    throw new Error("Failed to load today's appointments");
  }

  type RawAppt = {
    id: string;
    starts_at: string;
    ends_at: string;
    duration_minutes: number;
    status: AppointmentStatus;
    client_id: string;
    client:
      | (Pick<Client, "id" | "name" | "allergies" | "pronouns" | "email"> & { preferred_name?: string | null })
      | (Pick<Client, "id" | "name" | "allergies" | "pronouns" | "email"> & { preferred_name?: string | null })[]
      | null;
    service:
      | Pick<Service, "id" | "name" | "modality">
      | Pick<Service, "id" | "name" | "modality">[]
      | null;
    practitioner:
      | { id: string; display_name: string | null; color: string }
      | { id: string; display_name: string | null; color: string }[]
      | null;
  };
  const dayAppointments: TodayAppointment[] = (
    (apptRows ?? []) as unknown as RawAppt[]
  ).map((r) => ({
    id: r.id,
    starts_at: r.starts_at,
    ends_at: r.ends_at,
    duration_minutes: r.duration_minutes,
    status: r.status,
    client_id: r.client_id,
    client: Array.isArray(r.client) ? r.client[0] ?? null : r.client,
    service: Array.isArray(r.service) ? r.service[0] ?? null : r.service,
    practitioner: Array.isArray(r.practitioner)
      ? r.practitioner[0] ?? null
      : r.practitioner,
  }));

  const visibleAppointments = rosterVisits(dayAppointments, rosterScope, practitioner.id);

  const selectedDayClientIds = Array.from(
    new Set(visibleAppointments.map((a) => a.client_id)),
  );

  const currentAppointmentIdSet = !viewingToday
    ? new Set<string>()
    : currentAppointmentIds(visibleAppointments, renderNow.getTime());

  const bulkPromise = settleLater(
    timed("dashboard.bulk", () => Promise.all([
      teamPromise,
      getPinnedNotesByClient(studio.id, selectedDayClientIds),
      loadIntakeStatusByClient(supabase, studio.id, selectedDayClientIds),
      isOwner
        ? loadCardOnFileForStudio(studio.id, selectedDayClientIds)
        : Promise.resolve(null),
      getNextVisitsForRoster(supabase, studio.id, visibleAppointments, renderNow.toISOString()).catch(
        () => null,
      ),
    ])),
  );

  const apptIds = dayAppointments.map((a) => a.id);

  const paymentStatesPromise = settleLater(
    isOwner
      ? timed("dashboard.payment-states", () => getAppointmentPaymentStates(studio.id, apptIds, studio.timezone, isOwner))
      : Promise.resolve(new Map<string, AppointmentPaymentState>()),
  );
  const beforeTodayPreviewsPromise = settleLater(
    timed("dashboard.before-today", () => viewingToday
      ? getBeforeTodayPreviews(
          studio.id,
          visibleAppointments.map((a) => a.client_id),
          visibleAppointments.map((a) => ({
            clientId: a.client_id,
            appointmentId: a.id,
            startsAt: a.starts_at,
          })),
        )
      : Promise.resolve(new Map<string, BeforeTodayPreview>())),
  );
  const prepLoadsPromise = settleLater(
    timed("dashboard.prep-loads", () => loadLastChartedTreatmentsForClients({
      studioId: studio.id,
      requests: visibleAppointments.map((a) => ({
        requestKey: a.id,
        clientId: a.client_id,
        before: a.starts_at,
        excludeAppointmentId: a.id,
      })),
    })),
  );

  const plansForVisitPromise = prepLoadsPromise.then(
    (loads) => timed("dashboard.plans", () => immediateVisitPlans(supabase, studio.id, visibleAppointments, loads)),
  ).catch(() => new Map<string, string>());
  const sessionByAppointment = new Map<
    string,
    { sessionId: string; hasChartedArea: boolean }
  >();
  if (visibleAppointments.length > 0) {
    const { data: linkedSessions, error: linkedError } = await timed("dashboard.linked-sessions", async () => await supabase
      .from("sessions")
      .select("id, appointment_id")
      .eq("studio_id", studio.id)
      .in("appointment_id", apptIds)
      .is("deleted_at", null));
    if (linkedError) throw new Error("Failed to load charting status");
    const sessions = (linkedSessions ?? []) as Array<{
      id: string;
      appointment_id: string;
    }>;
    if (sessions.length > 0) {
      const { data: blockRows, error: blocksError } = await timed("dashboard.session-blocks", async () => await supabase
        .from("session_blocks")
        .select("session_id")
        .eq("studio_id", studio.id)
        .in("session_id", sessions.map((s) => s.id))
        .is("deleted_at", null));
      if (blocksError) throw new Error("Failed to load charting status");
      const sessionsWithAreas = new Set(
        ((blockRows ?? []) as Array<{ session_id: string }>).map(
          (b) => b.session_id,
        ),
      );
      for (const s of sessions) {
        sessionByAppointment.set(s.appointment_id, {
          sessionId: s.id,
          hasChartedArea: sessionsWithAreas.has(s.id),
        });
      }
    }
  }

  const [team, pinnedByClient, intakeByClient, cardOnFileLoad, nextVisits] =
    await bulkPromise;
  const boundaryCrossers = await boundaryRowsPromise;

  const paymentStates = await paymentStatesPromise;

  const beforeTodayPreviews = await beforeTodayPreviewsPromise;

  const prepLoads = await prepLoadsPromise;

  const plansForVisit = await plansForVisitPromise;
  const prepSummaryByAppointment = new Map<string, DashboardPrepSummary>();
  for (const appt of visibleAppointments) {
    const load = prepLoads.get(appt.id);
    if (!load) {
      prepSummaryByAppointment.set(
        appt.id,
        toDashboardPrepSummary({ memory: null, unavailable: false, planNote: null, timeZone: studio.timezone }),
      );
      continue;
    }
    prepSummaryByAppointment.set(
      appt.id,
      toDashboardPrepSummary({
        memory: load.treatment
          ? buildAppointmentPrepMemory(prepMemoryInputFromTreatment(load.treatment))
          : null,
        unavailable: load.unavailable,
        planNote: plansForVisit.get(appt.id) ?? null,
        timeZone: studio.timezone,
      }),
    );
  }

  const nowIsoForLabels = renderNow.toISOString();
  const todayWorkflowInputs: TodayWorkflowInput[] = (
    viewingToday ? visibleAppointments : []
  ).map(
    (appt) => {
      const preview = beforeTodayPreviews.get(appt.id) ?? null;
      const linked = sessionByAppointment.get(appt.id) ?? null;
      const charting: TodayCharting = todayChartingState(linked, appt.status);
      const intakeStatus = intakeByClient.get(appt.client_id) ?? null;
      const intake: TodayIntake = intakeStatus ?? "none";
      return {
        appointmentId: appt.id,
        clientId: appt.client_id,
        clientName: appt.client ? clientDisplayName(appt.client) : "Client",
        timeLabel: localTimeString12h(new Date(appt.starts_at), studio.timezone),
        status: appt.status,
        serviceName: appt.service?.name ?? null,
        unavailable: preview?.unavailable ?? false,
        hasHistory: preview?.hasHistory ?? false,
        nextVisitNote: preview?.nextVisitNote ?? null,
        cautionNote: preview?.cautionNote ?? null,
        cautionNotes: preview?.cautionNotes ?? [],
        setupLine: preview?.setupLine ?? null,
        ...(() => {
          const l = memorySourceLabels(preview?.sources, nowIsoForLabels, studio.timezone);
          return { notesSourceLabel: l.notes, setupSourceLabel: l.setup };
        })(),
        reminders: preview?.reminders ?? [],
        intake,
        charting,
      };
    },
  );
  const todayWorkflow = buildTodayWorkflow(todayWorkflowInputs);
  const workflowByAppointment = todayWorkflowByAppointment(todayWorkflow);

  const onboarding = await onboardingPromise;

  const birthdayRows = await birthdaysInTime(birthdays);

  return (
    <Overview open={overviewOpen}>
    <div className="flex flex-col gap-10">
      <DashboardPanels attentionCollapsed={attentionCollapsed} underBirthdays={birthdayRows?.length !== 0}>
      <header className="flex flex-col gap-y-1 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-x-2 lg:order-first lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 sm:contents">
          <h1 className="min-w-0 text-3xl font-semibold tracking-tight">Dashboard</h1>
          <Link
            href={calendarHrefForDashboardDay({
              selectedDay: selectedDayLocal,
              todayLocal,
            })}
            className={buttonClasses({ variant: "primary", className: "sm:col-start-3 sm:row-span-2 sm:row-start-1" })}
          >
            Book appointment
          </Link>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-2 sm:contents">
          <DashboardGreeting displayName={practitioner.display_name} />
          <div className="sm:col-start-2 sm:row-span-2 sm:row-start-1">
            <OverviewToggle />
          </div>
        </div>
      </header>

      <BirthdaysPlace birthdays={birthdayRows} later={birthdays} today={todayLocal} accentColor={studio.birthday_reminder_color} />

      <InsuranceNotice studioId={studio.id} timezone={studio.timezone} />

      {practitioner.role === "practitioner" && <StaffWelcome role="practitioner" membershipId={practitioner.id} />}

      {onboarding && (
        <div className="min-w-0 lg:col-span-2">
          <OnboardingSurface
            model={onboarding.model}
            initialOpen={onboarding.initialOpen}
            studioName={chosenName(studio.name, practitioner.email)}
            studioAddress={studio.address ?? ""}
            ownerName={chosenName(practitioner.display_name, practitioner.email)}
          />
        </div>
      )}

      <OverviewPart part="tiles" className="min-w-0 lg:-order-2 lg:col-span-2">
        {isOwner ? (
          <OwnerTiles key={`tiles:${selectedDayLocal}:${period}:${rosterScope}`} {...tileLinks} mine={rosterScope === "mine"} ownCalendars={studio.practitioner_capacity_enabled === true} findTimeHref={`/calendar?find=1${studio.practitioner_capacity_enabled === true ? tilePeople : ""}`} ahead={daysAheadPromise} openTime={openTimePromise} unfinished={unfinishedTilePromise} attention={attentionCountPromise} noNextBooking={noNextBookingPromise} />
        ) : (
          <PractitionerTiles key={`tiles:${selectedDayLocal}:${period}:${rosterScope}`} {...tileLinks} ahead={daysAheadPromise} charting={personalChartingPromise} unfinished={unfinishedTilePromise} />
        )}
        {isOwner && overviewOpen && (
          <Suspense key={`revenue:${selectedDayLocal}:${period}:${rosterScope}`} fallback={<div className="mt-3 min-h-[76px] rounded-xl border border-line bg-surface" />}>
            <ProjectedRevenueRow studio={studio} viewer={practitioner} />
          </Suspense>
        )}
        <PendingLink href={endOfDayHref({ day: selectedDayLocal, todayLocal, who: whoParam })} data-testid="overview-end-of-day" pendingLabel="Opening end of day…" className={buttonClasses({ variant: "quiet", className: "-ml-4 mt-2" })}>
          End of day
        </PendingLink>
      </OverviewPart>

      <TodaySection
        studioId={studio.id}
        practitionerId={practitioner.id}
        day={selectedDayLocal}
        scope={rosterScope}
        isToday={viewingToday}
        now={renderNow}
        rows={visibleAppointments.map((appt) => ({
          appt,
          rebookHref: dashboardRebookCalendarHref(appt.id, selectedDayLocal, period),
          todayBirthdayIds,
          insuranceBadges,
          viewerId: practitioner.id,
          nextVisit: nextVisits === null ? "unavailable" : nextVisits.get(appt.id) ?? null,
          workflow: workflowByAppointment.get(appt.id) ?? null,
          pinnedNotes: pinnedByClient.get(appt.client_id) ?? null,
          intakeStatus: intakeByClient.get(appt.client_id) ?? null,
          linkedSession: sessionByAppointment.get(appt.id) ?? null,
          paymentState: paymentStates.get(appt.id) ?? "unavailable",
          billed: isBilledVisit(paymentStates, appt.id),
          refundReviewedNote: refundReviewedNote(paymentStates, appt.id),
          isPartPaid: appointmentPartPaid(paymentStates, appt.id) !== null,
          isOwner,
          portalEnabled: clientSelfServicePolicyFromStudio(studio).portal,
          namesPractitioner: (rosterScope === "everyone" && team) || appt.practitioner?.id !== practitioner.id,
          historyAsked: viewingToday,
          isCurrent: currentAppointmentIdSet.has(appt.id),
          hasEnded: new Date(appt.ends_at).getTime() <= renderNow.getTime(),
          canEdit:
            appt.status === "confirmed" &&
            new Date(appt.starts_at).getTime() > renderNow.getTime() &&
            (isOwner || appt.practitioner?.id === practitioner.id),
          cardOnFile: resolveCardOnFileStatus(
            cardOnFileLoad,
            appt.client_id,
          ),
          prepSummary: prepSummaryByAppointment.get(appt.id) ??
            toDashboardPrepSummary({
              memory: null,
              unavailable: false,
              planNote: null,
            }),
          tz: studio.timezone,
          timeFormat: resolveTimeFormat(studio),
        }))}
        title={
          <h2 className="text-lg font-semibold tracking-tight">
            {dayHeading(selectedDayLocal, todayLocal)}
          </h2>
        }
        dateLabel={daySubLabel(selectedDayLocal, todayLocal) && (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            <span className="xl:hidden">{shortDayLabel(selectedDayLocal)}</span>
            <span className="max-xl:hidden">{daySubLabel(selectedDayLocal, todayLocal)}</span>
          </p>
        )}
        dayNavigation={
          <nav aria-label="Change day" className={DAY_NAV_GROUP}>
            {canGoBack ? (
              <PendingLink
                href={dashboardDayHref({
                  day: previousDay(selectedDayLocal),
                  todayLocal,
                  period,
                  who: whoParam,
                })}
                aria-label="Previous day"
                data-testid="dashboard-prev-day"
                pendingLabel="Loading day…"
                className={DAY_NAV_SEGMENT}
              >
                ←{" "}<span className={DAY_NAV_WORD}>Previous</span>
              </PendingLink>
            ) : (
              <span
                aria-label="Previous day"
                aria-disabled="true"
                data-testid="dashboard-prev-day"
                data-disabled="true"
                className={DAY_NAV_SEGMENT_DISABLED}
              >
                ←{" "}<span className={DAY_NAV_WORD}>Previous</span>
              </span>
            )}
            {viewingToday ? (
              <span
                aria-current="page"
                data-testid="dashboard-today"
                className={DAY_NAV_SEGMENT_CURRENT + DAY_NAV_DIVIDE}
              >
                Today
              </span>
            ) : (
              <PendingLink
                href={dashboardDayHref({ day: todayLocal, todayLocal, period, who: whoParam })}
                data-testid="dashboard-today"
                pendingLabel="Loading day…"
                className={DAY_NAV_SEGMENT + DAY_NAV_DIVIDE}
              >
                Today
              </PendingLink>
            )}
            {canGoForward ? (
              <PendingLink
                href={dashboardDayHref({
                  day: nextDay(selectedDayLocal),
                  todayLocal,
                  period,
                  who: whoParam,
                })}
                aria-label="Next day"
                data-testid="dashboard-next-day"
                pendingLabel="Loading day…"
                className={DAY_NAV_SEGMENT + DAY_NAV_DIVIDE}
              >
                <span className={DAY_NAV_WORD}>Next</span> →
              </PendingLink>
            ) : (
              <span
                aria-label="Next day"
                aria-disabled="true"
                data-testid="dashboard-next-day"
                data-disabled="true"
                className={DAY_NAV_SEGMENT_DISABLED + DAY_NAV_DIVIDE}
              >
                <span className={DAY_NAV_WORD}>Next</span> →
              </span>
            )}
          </nav>
        }
        scopeChoice={team && (
          <RosterScopeToggle
            scope={rosterScope}
            mineHref={rosterScopeHrefs({ day: selectedDayLocal, todayLocal, period, isOwner }).mine}
            everyoneHref={rosterScopeHrefs({ day: selectedDayLocal, todayLocal, period, isOwner }).everyone}
          />
        )}
        daySummary={!viewingToday && (
          <OverviewPart part="day">
          <SummaryStrip
            appointmentCount={visibleAppointments.length}
            clientCount={selectedDayClientIds.length}
            bookedTime={
              !overviewOpen
                ? null
                : boundaryCrossers === null
                ? "Unavailable"
                : formatInsightHours(
                    computeTimeInsights({
                      appointments: [
                        ...visibleAppointments.map((a) => ({ ...a, practitioner_id: a.practitioner?.id ?? null })),
                        ...boundaryCrossers,
                      ].map((a) => ({
                        id: a.id,
                        status: a.status,
                        starts_at: a.starts_at,
                        ends_at: a.ends_at,
                        practitioner_id: a.practitioner_id,
                      })),
                      period: insightPeriod(startUtc, endUtc),
                      selection: rosterInsightSelection(rosterScope, practitioner.id),
                    }).minutes,
                  )
            }
          />
          </OverviewPart>
        )}
        emptyDay={<EmptyDayState selectedDay={selectedDayLocal} todayLocal={todayLocal} />}
      />
      <AttentionPanel count={<Suspense fallback={null}><AttentionCount count={settleLater(loadAttentionCount(needs))} unfinished={() => countUnfinishedVisits(studio.id, renderNow.toISOString(), practitionerFilterForScope(rosterScope, practitioner.id))} /></Suspense>}>
        <PanelScroller testId="needs-attention-scroll" className="flex flex-col gap-3 p-4 page:pt-3">
          <Suspense
            key={`needs:${selectedDayLocal}:${period}:${rosterScope}`}
            fallback={<NeedsAttentionSkeleton />}
          >
            <UnfinishedVisitsNote studioId={studio.id} nowIso={renderNow.toISOString()} practitionerId={practitionerFilterForScope(rosterScope, practitioner.id)} viewAllHref={whoParam ? `${UNFINISHED_VIEW_ALL_HREF}?who=${whoParam}` : UNFINISHED_VIEW_ALL_HREF} />
            <NeedsAttentionSection {...needs} />
          </Suspense>
        </PanelScroller>
      </AttentionPanel>
      </DashboardPanels>

      <OverviewPart part="more" className="empty:hidden">
        {!isOwner ? null : !overviewOpen ? <SecondaryStackSkeleton /> : (
          <Suspense
            key={`${selectedDayLocal}:${period}:${rosterScope}`}
            fallback={<SecondaryStackSkeleton />}
          >
            <SecondaryStack
              staffManaged={staffManagedPromise}
              staffManagedRead={staffManagedReadPromise}
              practiceMetrics={practiceMetricsPromise}
              todayLocal={todayLocal}
              selectedDayLocal={selectedDayLocal}
              who={whoParam}
            />
          </Suspense>
        )}
      </OverviewPart>

      {isOwner && (
        <Suspense fallback={null}>
          <SetupReminders
            studio={studio}
            staffManaged={staffManagedPromise}
            bookingReadiness={bookingReadinessPromise}
            gettingStartedSignals={gettingStartedSignalsPromise}
            onboardingV2On={onboardingV2On}
          />
        </Suspense>
      )}
    </div>
    </Overview>
  );
}

function EmptyDayState({
  selectedDay,
  todayLocal,
}: {
  selectedDay: string;
  todayLocal: string;
}) {
  return (
    <div data-testid="dashboard-empty-day" className="flex flex-col items-start gap-3 rounded-b-xl bg-white px-5 py-10 dark:bg-neutral-900">
      <p className="text-lg font-medium">
        {emptyDayMessage(selectedDay, todayLocal)}
      </p>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        Use the quiet time to review the week or book an appointment.
      </p>
      <div className="flex flex-wrap gap-2">
        <Link
          href={calendarHrefForDashboardDay({ selectedDay, todayLocal })}
          className="inline-flex min-h-[44px] items-center rounded-md border border-neutral-300 px-3 text-sm hover:bg-white dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          View calendar
        </Link>
      </div>
    </div>
  );
}

async function loadIntakeStatusByClient(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  clientIds: ReadonlyArray<string>,
): Promise<Map<string, ClientIntakeForm["status"]>> {
  if (clientIds.length === 0) {
    return new Map<string, ClientIntakeForm["status"]>();
  }
  const { data, error } = await supabase
    .from("client_intake_forms")
    .select("client_id, status, created_at")
    .eq("studio_id", studioId)
    .in("client_id", clientIds as string[])
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (error) {
    throw new Error("Failed to load intake status");
  }
  return selectCurrentIntakeByClient((data ?? []) as TodayIntakeRow[]);
}

async function countActiveServices(studioId: string): Promise<number> {
  const services = await getActiveServices(studioId);
  return services.length;
}

type PaymentStatusForDashboard = {
  hasAccount: boolean;
  livemode: boolean | null;
  onboardingCompleted: boolean;
  payoutsEnabled: boolean;
};

async function loadPaymentStatus(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
): Promise<PaymentStatusForDashboard | typeof CHECK_UNAVAILABLE> {
  const { data, error } = await supabase.rpc(
    "get_studio_payment_settings_display",
    { p_studio_id: studioId, p_stripe_livemode: inferStripeLivemode() },
  );
  if (error) {
    console.error(
      JSON.stringify({
        event: "dashboard_payment_status_failed",
        code: dbErrorCode(error),
        studioId,
        timestamp: new Date().toISOString(),
      }),
    );
    return CHECK_UNAVAILABLE;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    return {
      hasAccount: false,
      livemode: null,
      onboardingCompleted: false,
      payoutsEnabled: false,
    };
  }
  return {
    hasAccount: row.account_status != null && row.account_status !== "not_connected",
    livemode: typeof row.livemode === "boolean" ? row.livemode : null,
    onboardingCompleted: row.onboarding_completed_at != null,
    payoutsEnabled: row.payouts_enabled === true,
  };
}
