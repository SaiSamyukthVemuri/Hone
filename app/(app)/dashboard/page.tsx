import { StaffWelcome } from "@/components/onboarding/staff-welcome";
import { Suspense } from "react";
import { SummaryStrip } from "./summary-strip";
import { dashboardRebookCalendarHref } from "@/lib/calendar/dashboard-rebook";
import { EditAppointmentButton } from "@/app/(app)/calendar/EditAppointmentButton";
import { getNextVisitsForRoster, type NextRosterVisit } from "@/lib/dashboard/next-visit-for-roster";
import { computeTimeInsights, formatInsightHours, insightPeriod } from "@/lib/calendar/time-insights";
import { getBoundaryCrossingAppointments } from "@/lib/calendar/boundary-appointments";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { SectionLabel } from "@/components/ui/section-label";
import {
  PendingContainerLink,
  PendingLink,
} from "@/components/pending-link";
import { createClient } from "@/lib/supabase/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { AppointmentCheckoutCell } from "@/components/appointment-checkout-cell";
import { checkoutChartOpenable } from "@/lib/billing/checkout-chart-rule";
import {
  getAppointmentPaymentStates,
  isBilledVisit,
  refundReviewedNote,
  type AppointmentPaymentState,
} from "@/lib/billing/appointment-payment-state";
import { timed } from "@/lib/observability/perf-timing";
import {
  requirePractitionerWithStudio,
  getPractitionersForStudio,
} from "@/lib/supabase/queries";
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
  emptyDayMessage,
  isViewingToday as isViewingTodayFn,
  nextDay,
  previousDay,
  resolveSelectedDay,
} from "@/lib/dashboard/day-navigation";
import { resolveDayNextAction } from "@/lib/dashboard/day-next-action";
import { getClientBirthdaysForMonth } from "@/lib/clients/birthday-queries";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import {
  addDays,
  formatTimeForStudio,
  localTimeString12h,
  localLongDate,
  localWeekdayDate,
  resolveTimeFormat,
  todayInTz,
  utcInstantFromLocal,
  type TimeFormat,
} from "@/lib/booking/tz";
import {
  getNewClientReadiness,
  type NewClientReadiness,
} from "@/lib/booking/new-client-readiness";
import {
  SecondaryStack,
  NeedsAttentionSection,
  DashboardBirthdays,
  NeedsAttentionHeadingCount,
  NeedsAttentionSkeleton,
  SecondaryStackSkeleton,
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
import {
  loadLastChartedTreatmentsForClients,
  type AppointmentPrepLoad,
} from "@/lib/sessions/last-treatment-loader";
import {
  buildAppointmentPrepMemory,
  prepMemoryInputFromTreatment,
  type AppointmentPrepMemory,
} from "@/lib/sessions/appointment-prep-memory";
import { DashboardTreatmentMemory } from "./dashboard-treatment-memory";
import {
  toDashboardPrepSummary,
  toDisclosureSummary,
  type DashboardPrepSummary,
} from "@/lib/dashboard/dashboard-prep-summary";
import {
  buildTodayWorkflow,
  todayWorkflowByAppointment,
  type TodayCharting,
  todayChartingState,
  type TodayIntake,
  type TodayWorkflowInput,
  type TodayWorkflowItem,
} from "@/lib/dashboard/today-workflow";
import { memorySourceLabels } from "@/lib/dashboard/memory-source-labels";
import {
  resolveTodayIntakeAction,
  selectCurrentIntakeByClient,
  type TodayIntakeRow,
} from "@/lib/dashboard/today-intake";
import { OwnerTiles, PractitionerTiles } from "./dashboard-tiles";
import { loadClientsWithNoNextBooking } from "@/lib/dashboard/no-next-visit";
import { loadOpenTime } from "@/lib/dashboard/open-time";
import { loadDaysAhead } from "@/lib/dashboard/tile-figures";
import { UnfinishedVisitsNote } from "./unfinished-visits-note";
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
import {
  loadCardOnFileForStudio,
  resolveCardOnFileStatus,
  shouldOfferPortalLink,
  type CardOnFileStatus,
} from "@/lib/payment-methods/card-on-file";
import { CardOnFilePill, CurrentPill } from "./today-status-pills";
import { DashboardQuickPin } from "./dashboard-quick-pin";
import { NextSessionReminder, VISIT_ACTION_CLASS, VisitActionRow } from "./visit-actions";
import { immediateVisitPlans } from "@/lib/dashboard/immediate-visit-plans";
import { RowSafetyLines } from "./row-safety-lines";
import { TodayPortalLinkButton } from "./TodayPortalLinkButton";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { getExpiringSterileItems } from "@/lib/record-keeping/queries";
import { checkDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { getGettingStartedSignals } from "@/lib/onboarding/getting-started";
import { buildOnboardingModel } from "@/lib/onboarding/steps";
import { getOnboardingSignals } from "@/lib/onboarding/signals";
import { getOnboardingRow, toPersisted } from "@/lib/onboarding/state";
import { OnboardingSurface } from "./onboarding/OnboardingSurface";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import type {
  Appointment,
  AppointmentStatus,
  Client,
  ClientIntakeForm,
  ClientPinnedNote,
  Service,
} from "@/lib/types/database";
import { DashboardGreeting } from "./DashboardGreeting";
import { dbErrorCode } from "@/lib/logging/error-class";

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

type TodayAppointment = Pick<
  Appointment,
  | "id"
  | "starts_at"
  | "ends_at"
  | "duration_minutes"
  | "status"
  | "client_id"
> & {
  client: Pick<Client, "id" | "name" | "allergies" | "pronouns" | "email"> | null;
  service: Pick<Service, "id" | "name" | "modality"> | null;
  practitioner: { id: string; display_name: string | null; color: string } | null;
};

const DAY_NAV_GROUP =
  "inline-flex items-stretch overflow-hidden rounded-md border border-neutral-300 dark:border-neutral-700";
const DAY_NAV_SEGMENT =
  "inline-flex min-h-[44px] items-center px-3 text-sm hover:bg-neutral-50 dark:hover:bg-neutral-900";
const DAY_NAV_SEGMENT_DISABLED =
  "inline-flex min-h-[44px] cursor-default items-center px-3 text-sm text-neutral-400 dark:text-neutral-600";
const DAY_NAV_SEGMENT_CURRENT =
  "inline-flex min-h-[44px] cursor-default items-center px-3 text-sm bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100";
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
  const birthdays = getClientBirthdaysForMonth(studio.id, Number(todayLocal.slice(5, 7)));
  const todayBirthdayIds = viewingToday ? birthdays.then(
    rows => new Set(rows.filter(row => row.day === Number(todayLocal.slice(8))).map(row => row.id)),
    () => new Set<string>(),
  ) : null;
  const attentionSourcesPromise = settleLater(
    timed("dashboard.attention-sources", () => Promise.all([
      getIntakesAwaitingReview(supabase, studio.id).catch(() => CHECK_UNAVAILABLE),
      countActiveServices(studio.id),
      isOwner ? loadPaymentStatus(supabase, studio.id) : Promise.resolve(null),
      birthdays,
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
    isOwner
      ? timed("dashboard.practice-metrics", () => getPracticeDashboardMetrics(studio.id, studio.timezone, period, {
          viewerIsOwner: true,
        }))
      : Promise.resolve(null),
  );
  const procedureActionsPromise = settleLater(
    (isOwner
      ? practiceMetricsPromise.then((m) => m!.actions)
      : getProcedureActionMetrics(studio.id)
    ).then((actions) => withDisplayNamesOnDetailGaps(supabase, studio.id, actions)),
  );
  const upcomingVisitClientsPromise = settleLater(
    timed("dashboard.upcoming-clients", () => getClientIdsWithUpcomingVisits(supabase, studio.id, renderNow.toISOString())).catch(
      () => CHECK_UNAVAILABLE,
    ),
  );
  const personalChartingPromise = settleLater(
    isOwner
      ? Promise.resolve(null)
      : timed("dashboard.personal-charting", () => getPersonalChartedWithin24h(studio.id, practitioner.id, renderNow.toISOString())).catch(
          () => CHECK_UNAVAILABLE,
        ),
  );
  const tile = <T,>(read: Promise<T>): Promise<T | null> => read.catch(() => null);
  // Security: a practitioner's tiles read their own work only, whatever the roster switch says.
  const tilePractitionerId = isOwner ? practitionerFilterForScope(rosterScope, practitioner.id) : practitioner.id;
  const daysAheadPromise = tile(loadDaysAhead(practitioner, studio, rosterScope, renderNow));
  const unfinishedTilePromise = tile(countUnfinishedVisits(studio.id, renderNow.toISOString(), tilePractitionerId));
  const openTimePromise = isOwner ? tile(loadOpenTime(practitioner, studio, rosterScope, renderNow)) : null;
  const noNextBookingPromise = isOwner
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
  const attentionCountPromise = isOwner ? tile(loadAttentionCount(needs)) : null;
  const tilePeople = tilePractitionerId ? `&people=${tilePractitionerId}` : "";
  const tileLinks = {
    clock: { now: renderNow, timezone: studio.timezone, timeFormat: resolveTimeFormat(studio) },
    todayHref: `${rosterScopeHrefs({ day: todayLocal, todayLocal, period, isOwner })[isOwner ? rosterScope : "mine"]}#appointments`,
    calendarHref: `/calendar?view=day&day=${todayLocal}${tilePeople}`,
  };

  const startUtc = utcInstantFromLocal(selectedDayLocal, "00:00", studio.timezone);
  const endUtc = utcInstantFromLocal(selectedDayEndLocal, "00:00", studio.timezone);

  const boundaryRowsPromise = viewingToday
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
      getPractitionersForStudio(studio.id),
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
  if (apptIds.length > 0) {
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

  const [practitioners, pinnedByClient, intakeByClient, cardOnFileLoad, nextVisits] =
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

  return (
    <div className="flex flex-col gap-10">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)] lg:items-start">
      <header className="flex flex-wrap items-center justify-between gap-3 lg:order-first lg:col-span-2">
        <div className="flex min-w-0 flex-col gap-1">
          <SectionLabel as="p">
            {localWeekdayDate(renderNow, studio.timezone)}
          </SectionLabel>
          <h1 className="text-3xl font-semibold tracking-tight">Dashboard</h1>
          <DashboardGreeting displayName={practitioner.display_name} />
        </div>
        <Link
          href={calendarHrefForDashboardDay({
            selectedDay: selectedDayLocal,
            todayLocal,
          })}
          className={buttonClasses({ variant: "primary" })}
        >
          Book appointment
        </Link>
      </header>

      {practitioner.role === "practitioner" && <StaffWelcome role="practitioner" membershipId={practitioner.id} />}

      {onboarding && (
        <div className="min-w-0 lg:col-span-2">
          <OnboardingSurface
            model={onboarding.model}
            initialOpen={onboarding.initialOpen}
            studioName={studio.name}
            ownerName={practitioner.display_name ?? ""}
          />
        </div>
      )}

      <div className="min-w-0 lg:-order-2 lg:col-span-2">
        {openTimePromise && attentionCountPromise && noNextBookingPromise ? (
          <OwnerTiles key={`tiles:${selectedDayLocal}:${period}:${rosterScope}`} {...tileLinks} mine={rosterScope === "mine"} ownCalendars={studio.practitioner_capacity_enabled === true} findTimeHref={`/calendar?find=1${studio.practitioner_capacity_enabled === true ? tilePeople : ""}`} ahead={daysAheadPromise} openTime={openTimePromise} unfinished={unfinishedTilePromise} attention={attentionCountPromise} noNextBooking={noNextBookingPromise} />
        ) : (
          <PractitionerTiles key={`tiles:${selectedDayLocal}:${period}:${rosterScope}`} {...tileLinks} ahead={daysAheadPromise} charting={personalChartingPromise} unfinished={unfinishedTilePromise} />
        )}
      </div>

      <section id="appointments" aria-label="Appointments" className="flex min-w-0 scroll-mt-20 flex-col rounded-xl border border-neutral-200 dark:border-neutral-800">
        <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">
              {dayHeading(selectedDayLocal, todayLocal)}
            </h2>
            {daySubLabel(selectedDayLocal, todayLocal) && (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                {daySubLabel(selectedDayLocal, todayLocal)}
              </p>
            )}
          </div>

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
                ← Previous
              </PendingLink>
            ) : (
              <span
                aria-label="Previous day"
                aria-disabled="true"
                data-testid="dashboard-prev-day"
                data-disabled="true"
                className={DAY_NAV_SEGMENT_DISABLED}
              >
                ← Previous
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
                Next →
              </PendingLink>
            ) : (
              <span
                aria-label="Next day"
                aria-disabled="true"
                data-testid="dashboard-next-day"
                data-disabled="true"
                className={DAY_NAV_SEGMENT_DISABLED + DAY_NAV_DIVIDE}
              >
                Next →
              </span>
            )}
          </nav>
          {practitioners.length > 1 && (
            <RosterScopeToggle
              scope={rosterScope}
              mineHref={rosterScopeHrefs({ day: selectedDayLocal, todayLocal, period, isOwner }).mine}
              everyoneHref={rosterScopeHrefs({ day: selectedDayLocal, todayLocal, period, isOwner }).everyone}
            />
          )}

        </div>

        {!viewingToday && <SummaryStrip
          appointmentCount={visibleAppointments.length}
          clientCount={selectedDayClientIds.length}
          bookedTime={
            boundaryCrossers === null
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
        />}

        {visibleAppointments.length === 0 ? (
          <EmptyDayState selectedDay={selectedDayLocal} todayLocal={todayLocal} />
        ) : (
          <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {visibleAppointments.map((appt) => (
              <li key={appt.id}>
                <AppointmentRow
                  appt={appt}
                  rebookHref={dashboardRebookCalendarHref(appt.id, selectedDayLocal, period)}
                  todayBirthdayIds={todayBirthdayIds}
                  viewerId={practitioner.id}
                  nextVisit={nextVisits === null ? "unavailable" : nextVisits.get(appt.id) ?? null}
                  workflow={workflowByAppointment.get(appt.id) ?? null}
                  pinnedNotes={pinnedByClient.get(appt.client_id) ?? null}
                  intakeStatus={intakeByClient.get(appt.client_id) ?? null}
                  linkedSession={sessionByAppointment.get(appt.id) ?? null}
                  paymentState={paymentStates.get(appt.id) ?? "unavailable"}
                  billed={isBilledVisit(paymentStates, appt.id)}
                  refundReviewedNote={refundReviewedNote(paymentStates, appt.id)}
                  isOwner={isOwner}
                  portalEnabled={clientSelfServicePolicyFromStudio(studio).portal}
                  historyAsked={viewingToday}
                  isCurrent={currentAppointmentIdSet.has(appt.id)}
                  hasEnded={new Date(appt.ends_at).getTime() <= renderNow.getTime()}
                  canEdit={
                    appt.status === "confirmed" &&
                    new Date(appt.starts_at).getTime() > renderNow.getTime() &&
                    (isOwner || appt.practitioner?.id === practitioner.id)
                  }
                  cardOnFile={resolveCardOnFileStatus(
                    cardOnFileLoad,
                    appt.client_id,
                  )}
                  prepSummary={
                    prepSummaryByAppointment.get(appt.id) ??
                    toDashboardPrepSummary({
                      memory: null,
                      unavailable: false,
                      planNote: null,
                    })
                  }
                  tz={studio.timezone}
                  timeFormat={resolveTimeFormat(studio)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section id="needs-attention" aria-labelledby="needs-attention-heading" className="flex min-w-0 scroll-mt-20 flex-col gap-3 rounded-xl border border-neutral-200 p-3 sm:p-4 dark:border-neutral-800">
        <div className="flex min-h-[44px] items-center justify-between gap-3">
          <h2 id="needs-attention-heading" className="text-lg font-semibold tracking-tight">
            Needs attention
          </h2>
          <NeedsAttentionHeadingCount
            key={`needs-count:${selectedDayLocal}:${period}:${rosterScope}`}
            {...needs}
          />
        </div>
        <Suspense
          key={`needs:${selectedDayLocal}:${period}:${rosterScope}`}
          fallback={<NeedsAttentionSkeleton />}
        >
          <UnfinishedVisitsNote studioId={studio.id} nowIso={renderNow.toISOString()} practitionerId={practitionerFilterForScope(rosterScope, practitioner.id)} viewAllHref={whoParam ? `${UNFINISHED_VIEW_ALL_HREF}?who=${whoParam}` : UNFINISHED_VIEW_ALL_HREF} />
          <NeedsAttentionSection {...needs} />
        </Suspense>
      </section>
      <DashboardBirthdays
        key={`birthdays:${selectedDayLocal}:${period}:${rosterScope}`}
        attentionSources={attentionSourcesPromise}
        today={todayLocal}
        accentColor={studio.birthday_reminder_color}
      />
      </div>

      {isOwner && (
      <Suspense
        key={`${selectedDayLocal}:${period}:${rosterScope}`}
        fallback={<SecondaryStackSkeleton />}
      >
        <SecondaryStack
          attentionSources={attentionSourcesPromise}
          staffManaged={staffManagedPromise}
          staffManagedRead={staffManagedReadPromise}
          bookingReadiness={bookingReadinessPromise}
          practiceMetrics={practiceMetricsPromise}
          gettingStartedSignals={gettingStartedSignalsPromise}
          studio={studio}
          isOwner={isOwner}
          onboardingV2On={onboardingV2On}
          todayLocal={todayLocal}
          selectedDayLocal={selectedDayLocal}
          who={whoParam}
        />
      </Suspense>
      )}
    </div>
  );
}

async function BirthdayTodayBadge({ clientId, ids }: { clientId: string; ids: Promise<Set<string>> }) {
  if (!(await ids).has(clientId)) return null;
  return <span className="rounded-full bg-rose-50 px-2 py-1 font-medium text-rose-900 dark:bg-rose-950/50 dark:text-rose-200">Birthday today</span>;
}

function AppointmentRow({
  appt,
  todayBirthdayIds,
  viewerId,
  rebookHref,
  nextVisit,
  workflow,
  pinnedNotes,
  intakeStatus,
  linkedSession,
  paymentState,
  billed,
  refundReviewedNote,
  isOwner,
  portalEnabled,
  prepSummary,
  historyAsked,
  isCurrent,
  hasEnded,
  canEdit,
  cardOnFile,
  tz,
  timeFormat,
}: {
  appt: TodayAppointment;
  viewerId: string;
  todayBirthdayIds: Promise<Set<string>> | null;
  rebookHref: string;
  nextVisit: NextRosterVisit | "unavailable" | null;
  workflow: TodayWorkflowItem | null;
  pinnedNotes: ReadonlyArray<Pick<ClientPinnedNote, "id" | "text" | "created_by_practitioner_id">> | null;
  intakeStatus: ClientIntakeForm["status"] | null;
  linkedSession: { sessionId: string; hasChartedArea: boolean } | null;
  paymentState: AppointmentPaymentState;
  billed: boolean;
  refundReviewedNote: string | null;
  isOwner: boolean;
  prepSummary: DashboardPrepSummary;
  historyAsked: boolean;
  isCurrent: boolean;
  hasEnded: boolean;
  canEdit: boolean;
  cardOnFile: CardOnFileStatus | null;
  portalEnabled: boolean;
  tz: string;
  timeFormat: TimeFormat;
}) {
  const nextAction = resolveDayNextAction({
    status: appt.status,
    clientId: appt.client_id,
    appointmentId: appt.id,
    history: !historyAsked
      ? { asked: false }
      : prepSummary.unavailable && !(workflow?.hasHistory ?? false)
        ? { asked: false }
        : {
            asked: true,
            hasHistory:
              (workflow?.hasHistory ?? false) || prepSummary.hasTreatment,
          },
    sessionId: linkedSession?.sessionId ?? null,
    hasChartedArea: linkedSession?.hasChartedArea ?? false,
    hasEnded,
  });
  const intakeAction = resolveTodayIntakeAction({
    status: intakeStatus,
    clientId: appt.client_id,
  });
  const time = formatTimeForStudio(new Date(appt.starts_at), tz, timeFormat);
  const endTime = formatTimeForStudio(new Date(appt.ends_at), tz, timeFormat);
  const performerName = appt.practitioner?.display_name?.trim();
  const performerColor = resolvePractitionerColor(appt.practitioner?.color);
  const serviceName = appt.service?.name ?? null;
  const modality =
    appt.service?.modality && !serviceName?.toLowerCase().includes(appt.service.modality.toLowerCase())
      ? appt.service.modality
      : null;
  const showAllergyFlag = !!appt.client?.allergies;
  const chartHref = linkedSession
    ? `/clients/${appt.client_id}/sessions/${linkedSession.sessionId}`
    : appt.status === "confirmed" || appt.status === "completed"
      ? `/clients/${appt.client_id}/sessions/new?appointment_id=${encodeURIComponent(appt.id)}`
      : null;
  const offerPortalLink = shouldOfferPortalLink(cardOnFile);

  const clientLabel = appt.client ? clientDisplayName(appt.client) : "Client deleted";
  return (
    <div
      id={`appointment-${appt.id}`}
      tabIndex={-1}
      data-testid={isCurrent ? "today-current-row" : undefined}
      data-current={isCurrent ? "true" : undefined}
      className={`group/visit scroll-mt-20 min-w-0 max-w-full flex flex-wrap items-start gap-x-3 gap-y-1 py-3 pr-4 ${
        isCurrent
          ? "border-l-4 border-l-accent bg-surface-sunken pl-3 dark:border-l-blue-400 dark:bg-blue-950/40 dark:hover:bg-blue-950/60"
          : "pl-4 hover:bg-neutral-50 dark:hover:bg-neutral-900"
      }`}
    >
        <div data-testid="today-row-body" className="relative isolate flex min-w-0 basis-full gap-3">
          <div className="w-20 flex-none text-sm font-medium tabular-nums text-neutral-700 dark:text-neutral-300">
            <span>{time}</span>
            <span className="block text-xs font-normal text-neutral-500" data-testid="today-row-end-time">
              {endTime}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 text-xs leading-4">
              {appt.client ? (
                <PendingLink
                  href={`/clients/${appt.client.id}`}
                  prefetch={false}
                  pendingLabel="Opening client…"
                  className="z-10 min-h-11 min-w-11 max-w-full truncate py-3 text-sm font-medium leading-5 pointer-fine:min-h-0 pointer-fine:min-w-0 pointer-fine:py-0 underline-offset-2 hover:underline"
                  data-testid="today-row-client-name"
                  title={clientLabel}
                >
                  <span className="block truncate">{clientLabel}</span>
                </PendingLink>
              ) : (
                <span className="text-sm font-medium leading-5">{clientLabel}</span>
              )}
              {todayBirthdayIds && (
                <Suspense fallback={null}>
                  <BirthdayTodayBadge clientId={appt.client_id} ids={todayBirthdayIds} />
                </Suspense>
              )}
              {isCurrent && <CurrentPill />}
              <AppointmentStatusPill status={appt.status} />
              {isOwner && <CardOnFilePill status={cardOnFile} />}
              {nextAction.chip && (
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium ${
                    nextAction.chip === "Charting needed" || nextAction.chip === "Not finished"
                      ? "bg-warning-surface text-warning-fg dark:bg-amber-900/40 dark:text-amber-200"
                      : "bg-success-surface text-success-fg dark:bg-emerald-900/40 dark:text-emerald-200"
                  }`}
                >
                  {nextAction.chip}
                </span>
              )}
              <IntakePill status={intakeStatus} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm leading-5 text-neutral-600 dark:text-neutral-400">
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                {serviceName && <span>{serviceName}</span>}
                {modality && <span>{serviceName ? " · " : ""}{modality}</span>}
                <span>
                  {(serviceName || modality) ? " · " : ""}
                  {appt.duration_minutes} min
                </span>
              </span>
              {performerName ? (
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={`inline-block h-2 w-2 rounded-full ${performerColor.bg}`}
                  />
                  <span className="text-neutral-600 dark:text-neutral-400">
                    {performerName}
                  </span>
                </span>
              ) : (
                <span className="text-neutral-400 dark:text-neutral-500">
                  Unassigned
                </span>
              )}
              {showAllergyFlag && (
                <span className="inline-flex items-center rounded-full bg-rose-100 px-2 py-0.5 font-medium text-rose-900 dark:bg-rose-900/40 dark:text-rose-200">
                  Allergies
                </span>
              )}
            </div>
            <RowSafetyLines
              pinnedNotes={appt.client ? null : pinnedNotes}
              unavailable={workflow ? workflow.unavailable : prepSummary.unavailable}
              caution={workflow && !workflow.unavailable && workflow.hasHistory ? workflow.caution : null}
              cautionSource={workflow && !workflow.unavailable && workflow.hasHistory ? workflow.notesSourceLabel : null}
              lastTreatment={prepSummary.hasTreatment ? prepSummary.compactSummary : null}
            />
          </div>
          <PendingContainerLink
            href={`/calendar/${appt.id}`}
            pendingLabel="Opening appointment…"
            data-testid="today-row-appointment-link"
            className="absolute! inset-0 rounded-sm"
          >
            <span className="sr-only">Open appointment for {clientLabel} at {time}</span>
          </PendingContainerLink>
        </div>
        {appt.client && (
          <div className="order-1 ml-[5.75rem] min-w-0 basis-full">
            <DashboardQuickPin
              clientId={appt.client_id}
              clientName={clientLabel}
              pinnedNotes={(pinnedNotes ?? []).map(({ id, text, created_by_practitioner_id }) => ({ id, text, created_by_practitioner_id }))}
              viewer={{ isOwner, practitionerId: viewerId }}
            />
          </div>
        )}
        <VisitActionRow
          checkout={isOwner ? (
            <AppointmentCheckoutCell
              appointmentId={appt.id}
              status={appt.status}
              paymentState={paymentState}
              billed={billed}
              refundReviewedNote={refundReviewedNote}
              dashboardStartsAt={appt.starts_at}
              dashboardVisitLabel={[clientLabel, serviceName, time].filter(Boolean).join(" · ")}
              dashboardCardOnFile={cardOnFile}
              dashboardChartOpenable={checkoutChartOpenable({ clientId: appt.client_id, practitionerId: appt.practitioner?.id, modality: appt.service?.modality }, viewerId)}
              buttonClassName={VISIT_ACTION_CLASS}
            />
          ) : null}
          rebookHref={rebookHref}
          chartHref={chartHref}
          clientHref={appt.client ? `/clients/${appt.client_id}` : undefined}
          nextAction={nextAction.href !== chartHref || nextAction.label === "Finish visit" ? nextAction : null}
          consultation={{
            href: `/clients/${appt.client_id}?tab=notes`,
            label: "Notes",
          }}
          intake={intakeAction}
          edit={
            canEdit ? (
              <EditAppointmentButton appointmentId={appt.id} label="Edit" size="sm" />
            ) : null
          }
        />
        <div className="order-1 ml-[5.75rem] mt-1 basis-full text-xs leading-5 text-neutral-600 dark:text-neutral-400">
          <span className="font-medium">Upcoming session</span>{" · "}
          {nextVisit === "unavailable" ? "Couldn’t load upcoming sessions" : nextVisit ? (
            <PendingLink href={`/calendar/${nextVisit.id}`} pendingLabel="Opening appointment…" className="underline-offset-2 hover:underline">
              {localLongDate(new Date(nextVisit.starts_at), tz)} · {formatTimeForStudio(new Date(nextVisit.starts_at), tz, timeFormat)}
              <span className="block text-fg-muted">
                {[nextVisit.service?.name, `${nextVisit.duration_minutes} min`, nextVisit.practitioner?.display_name].filter(Boolean).join(" · ")}
              </span>
            </PendingLink>
          ) : "No upcoming session booked"}
        </div>
        <div data-testid="today-row-details" className="order-2 min-w-0 basis-full pl-1 sm:pl-[5.75rem]">
          {prepSummary.remember && <NextSessionReminder note={prepSummary.remember} />}
          {workflow && !workflow.unavailable && !workflow.hasHistory && !prepSummary.hasTreatment && !prepSummary.unavailable && (
            <p className="text-xs text-neutral-500">New client · No charted history yet</p>
          )}
          <div className="text-xs">
            {(prepSummary.hasTreatment || prepSummary.unavailable) && (
              <DashboardTreatmentMemory
                appointmentId={appt.id}
                clientId={appt.client_id}
                clientName={appt.client ? clientDisplayName(appt.client) : "this client"}
                timeZone={tz}
                summary={toDisclosureSummary(prepSummary)}
              />
            )}
          </div>
          {workflow && workflow.missingRecords.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {workflow.missingRecords.map(r => (
                <span key={r} data-testid="missing-record-chip" className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">{r}</span>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-start gap-x-3 gap-y-1">
            {offerPortalLink && (
              <TodayPortalLinkButton
                clientId={appt.client_id}
                clientHasEmail={!!appt.client?.email?.trim()}
                portalEnabled={portalEnabled}
              />
            )}
          </div>
        </div>

    </div>
  );
}

function AppointmentStatusPill({ status }: { status: AppointmentStatus }) {
  if (status === "confirmed") return null;
  const variant: Record<
    "completed" | "no_show" | "cancelled",
    { label: string; classes: string }
  > = {
    completed: {
      label: "Completed",
      classes:
        "bg-status-neutral-surface text-status-neutral-fg dark:bg-neutral-800 dark:text-neutral-300",
    },
    no_show: {
      label: "No-show",
      classes:
        "bg-warning-surface text-warning-fg dark:bg-amber-900/40 dark:text-amber-200",
    },
    cancelled: {
      label: "Cancelled",
      classes:
        "bg-status-neutral-surface text-status-neutral-fg dark:bg-neutral-800 dark:text-neutral-300",
    },
  };
  const v = variant[status as "completed" | "no_show" | "cancelled"];
  if (!v) return null;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium ${v.classes}`}
    >
      {v.label}
    </span>
  );
}

function IntakePill({
  status,
}: {
  status: ClientIntakeForm["status"] | null;
}) {
  if (!status) {
    return (
      <span className="font-medium text-warning-fg dark:text-amber-400">
        No intake on file
      </span>
    );
  }
  if (status === "reviewed") {
    return (
      <span className="text-success-fg dark:text-emerald-400">
        Intake reviewed
      </span>
    );
  }
  if (status === "submitted") {
    return (
      <span className="font-medium text-warning-fg dark:text-amber-400">
        Intake awaiting review
      </span>
    );
  }
  if (status === "in_progress") {
    return (
      <span className="font-medium text-warning-fg dark:text-amber-400">
        Intake in progress
      </span>
    );
  }
  return null;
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
