import { Suspense } from "react";
import Link from "next/link";
import { PendingContainerLink } from "@/components/pending-link";

import type { NewClientReadiness } from "@/lib/booking/new-client-readiness";
import { BookingSetupCard } from "./BookingSetupCard";
import { SetupStateNotice } from "./setup-state-notice";
import { SetupGuideCard } from "@/components/onboarding/setup-guide";
import { loadDashboardSetupGuide } from "@/lib/onboarding/setup-guide-read";
import { buildSetupCardState } from "@/lib/dashboard/setup-card-model";
import { STAFF_MANAGED_UNKNOWN } from "@/lib/dashboard/staff-managed";
import { getClientBirthdaysForMonth } from "@/lib/clients/birthday-queries";
import { resolveBirthdayColor } from "@/lib/birthday-colors";
import type { BirthdayReminderColor, Studio } from "@/lib/types/database";
import { ChartedWithin24hCard, PracticeSnapshot } from "./practice-snapshot";
import {
  getPracticeDashboardMetrics,
  PROCEDURE_RECORD_WINDOW,
  type ProcedureActionMetrics,
} from "@/lib/dashboard/practice-metrics";
import { getMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import { EXPIRING_SUPPLIES_LIMIT, getExpiringSterileItems } from "@/lib/record-keeping/queries";
import { DISINFECTANT_NOTICE_LIMIT, type DisinfectantNoticeCheck } from "@/lib/notifications/disinfectant-alerts";
import { NeedsAttentionPanel } from "./needs-attention-panel";
import { buildDashboardTodo } from "@/lib/dashboard/todo-model";
import {
  buildNeedsAttention,
  CHECK_UNAVAILABLE,
  type NeedsAttention,
} from "@/lib/dashboard/needs-attention-model";
import { applyDismissals, headingCount, resolvedStudioDismissalKeys, type DismissedRow } from "@/lib/dashboard/needs-attention-visibility";
import { loadMyDismissals, restoreResolvedDismissals } from "@/lib/dashboard/attention-dismissal-store";
import { dashboardDismissalsEnabled } from "@/lib/dashboard/dismissals-gate";
import { dashboardUnpaidEnabled } from "@/lib/dashboard/unpaid-gate";
import { loadUnpaidAttention, UNPAID_DEFAULT_WINDOW_DAYS } from "@/lib/dashboard/unpaid-attention";
import { dismissedUnpaidKeys } from "@/lib/dashboard/unpaid-dismissal";
import type { IntakeAwaitingReview } from "@/lib/dashboard/intakes-awaiting-review";
import {
  buildGettingStarted,
  isGettingStartedComplete,
  getGettingStartedSignals,
} from "@/lib/onboarding/getting-started";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { DISCLOSURE_CHEVRON, INTERACTIVE_CARD, cx } from "@/components/ui/control-base";
import { Skeleton } from "@/components/ui/skeleton";

type AttentionSources = readonly [
  ReadonlyArray<IntakeAwaitingReview> | typeof CHECK_UNAVAILABLE,
  number,
  | Parameters<typeof buildDashboardTodo>[0]["studio"]["paymentStatus"]
  | typeof CHECK_UNAVAILABLE,
  Awaited<ReturnType<typeof getClientBirthdaysForMonth>>,
];

type Props = {
  attentionSources: Promise<AttentionSources>;
  staffManaged: Promise<boolean>;
  staffManagedRead: Promise<boolean | typeof STAFF_MANAGED_UNKNOWN>;
  bookingReadiness: Promise<NewClientReadiness | null>;
  practiceMetrics: Promise<Awaited<
    ReturnType<typeof getPracticeDashboardMetrics>
  > | null>;
  gettingStartedSignals: Promise<
    Awaited<ReturnType<typeof getGettingStartedSignals>>
  >;
  studio: Studio;
  isOwner: boolean;
  onboardingV2On: boolean;
  todayLocal: string;
  selectedDayLocal: string;
  who?: string | null;
};

export function SecondaryStackSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-live="off"
      data-testid="secondary-stack-pending"
      className="flex flex-col gap-10"
    >
      <section className="flex flex-col gap-3">
        <Skeleton className="h-7 w-24" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </section>
      <section className="flex flex-col gap-3">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-12 w-full" />
      </section>
      <section className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-10 w-full" />
      </section>
    </div>
  );
}

async function BirthdaysFromBundle({
  attentionSources,
  today,
  accentColor,
}: {
  attentionSources: Promise<AttentionSources>;
  today: string;
  accentColor: BirthdayReminderColor;
}) {
  const [, , , birthdaysThisMonth] = await attentionSources;
  return (
    <BirthdaysThisMonth
      birthdays={birthdaysThisMonth}
      today={today}
      accentColor={accentColor}
    />
  );
}

export function DashboardBirthdays(props: {
  attentionSources: Promise<AttentionSources>;
  today: string;
  accentColor: BirthdayReminderColor;
}) {
  return (
    <Suspense fallback={null}>
      <BirthdaysFromBundle {...props} />
    </Suspense>
  );
}

export async function SecondaryStack({
  staffManaged: staffManagedPromise,
  staffManagedRead: staffManagedReadPromise,
  bookingReadiness,
  practiceMetrics: practiceMetricsPromise,
  gettingStartedSignals: gettingStartedSignalsPromise,
  studio,
  isOwner,
  onboardingV2On,
  todayLocal,
  selectedDayLocal,
  who = null,
}: Props) {
  const staffManaged = await staffManagedPromise;
  const staffManagedUnknown = (await staffManagedReadPromise) === STAFF_MANAGED_UNKNOWN;

  const readiness = await bookingReadiness;

  const practiceMetrics = await practiceMetricsPromise;

  const gettingStartedSignals = await gettingStartedSignalsPromise;
  const gettingStarted = buildGettingStarted(gettingStartedSignals);
  const setupCard = buildSetupCardState({ isOwner, readiness, studio });

  const setupComplete = isGettingStartedComplete(gettingStarted);
  const appointmentsKnown = gettingStartedSignals.nextStepSignalsAvailable || gettingStartedSignals.appointments > 0;
  const setupGuide = await loadDashboardSetupGuide({ role: isOwner ? "owner" : "practitioner" }, studio, {
    readiness,
    activeServices: gettingStartedSignals.activeServices,
    appointments: appointmentsKnown ? gettingStartedSignals.appointments : null,
  });

  const linkRow = cx("flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-xl border border-line bg-surface px-4 py-3 text-sm", INTERACTIVE_CARD);
  const financialsLink = practiceMetrics && (
    <PendingContainerLink href={`/financials?period=${practiceMetrics.period}`} prefetch={false} className={linkRow}>
      <span className="font-medium">Financials</span>
      <span className="text-fg-muted">Service value and payments, on their own screen &rarr;</span>
    </PendingContainerLink>
  );
  const capacityLink = (
    <PendingContainerLink href="/dashboard/capacity" className={linkRow}>
      <span className="font-medium">Practice capacity</span>
      <span className="text-fg-muted">
        Who is in treatment, and who has no treatment booked &rarr;
      </span>
    </PendingContainerLink>
  );

  return (
    <div className="flex flex-col gap-10">
      {isOwner && staffManagedUnknown && (
        <p
          role="status"
          data-testid="staff-managed-unknown"
          className="rounded-xl bg-warning-surface px-4 py-3 text-sm text-warning-fg"
        >
          Could not read your client cancel and reschedule settings just now.
          Figures below use the standard view and may include items (such as
          late cancellations) that your settings would hide.
        </p>
      )}
      {isOwner && practiceMetrics && (
        <PracticeSnapshot
          metrics={practiceMetrics}
          selectedDay={selectedDayLocal}
          todayLocal={todayLocal}
          who={who}
          staffManaged={staffManaged}
        >
          {financialsLink}
          {capacityLink}
        </PracticeSnapshot>
      )}
      {isOwner && !practiceMetrics && capacityLink}

      <div data-testid="dashboard-lower-row" className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          {isOwner && practiceMetrics && <ChartedWithin24hCard metrics={practiceMetrics} />}
        </div>
        <div className="flex min-w-0 flex-col gap-4">

        {setupGuide && <SetupGuideCard guide={setupGuide} />}
        {!(setupGuide && setupCard.kind === "finish_launch") && <SetupStateNotice state={setupCard} />}
        {isOwner &&
          readiness &&
          readiness.status !== "ready" &&
          setupCard.kind !== "paused_by_owner" && (
            setupGuide ? null : <BookingSetupCard readiness={readiness} staffManaged={staffManaged} />
          )}
        </div>
      </div>

      {isOwner && !onboardingV2On && !setupComplete && (
        setupGuide ? null : <Link
          href="/getting-started"
          className={cx("flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-4 py-3", INTERACTIVE_CARD)}
        >
          <span className="text-sm font-medium">Getting started</span>
          <span className="text-xs text-neutral-500">
            {gettingStartedSignals.nextStepSignalsAvailable
              ? `${gettingStarted.autoDone} of ${gettingStarted.autoTotal} steps complete`
              : "Some steps could not be checked just now"}
          </span>
        </Link>
      )}

    </div>
  );
}

function BirthdaysThisMonth({
  birthdays,
  today,
  accentColor,
}: {
  birthdays: ReadonlyArray<{ id: string; name: string; month: number; day: number }>;
  today: string;
  accentColor: BirthdayReminderColor;
}) {
  if (birthdays.length === 0) return null;

  const todayDay = parseInt(today.slice(8, 10), 10);
  const accent = resolveBirthdayColor(accentColor);

  const ordered = [
    ...birthdays.filter((b) => b.day === todayDay),
    ...birthdays.filter((b) => b.day !== todayDay),
  ];
  const VISIBLE = 4;
  const rest = ordered.slice(VISIBLE);
  const chip = (b: (typeof birthdays)[number]) => {
    const isToday = b.day === todayDay;
    return (
      <li
        key={b.id}
        className={`flex min-w-0 max-w-full items-center gap-x-2 rounded-md border px-2.5 py-1 ${accent.card}`}
      >
        <Link
          href={`/clients/${b.id}?tab=personal`}
          className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere] hover:underline"
        >
          {b.name}
        </Link>
        <span className={`text-xs tabular-nums ${accent.mutedText}`}>
          {formatMonthDay(b.month, b.day)}
        </span>
        {isToday && (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${accent.badge}`}
          >
            Today
          </span>
        )}
      </li>
    );
  };
  return (
    <section data-testid="dashboard-birthdays" className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-4 py-2.5 lg:-order-1 lg:col-span-2">
      <h2 className="text-sm font-semibold">Birthdays this month</h2>
      {rest.length > 0 && (
        <details className="group peer ml-auto">
          <summary aria-controls="dashboard-birthday-list" className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-surface-sunken focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">Show {rest.length} more</span>
            <span className="hidden group-open:inline">Show fewer</span>
            <svg aria-hidden="true" viewBox="0 0 16 16" className={cx("size-4 fill-none stroke-current stroke-2", DISCLOSURE_CHEVRON)}>
              <path d="m4 6 4 4 4-4" />
            </svg>
          </summary>
        </details>
      )}
      <ul id="dashboard-birthday-list" className="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-2 [&>li:nth-child(n+5)]:hidden peer-open:[&>li:nth-child(n+5)]:flex">
        {ordered.map(chip)}
      </ul>
    </section>
  );
}

const MONTH_NAMES: ReadonlyArray<string> = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function formatMonthDay(month: number, day: number): string {
  const name = MONTH_NAMES[month - 1] ?? "";
  return `${name.slice(0, 3)} ${day}`;
}

type NeedsAttentionInputs = {
  attentionSources: Promise<AttentionSources>;
  staffManaged: Promise<boolean>;
  procedureActions: Promise<ProcedureActionMetrics>;
  upcomingVisitClients: Promise<ReadonlySet<string> | typeof CHECK_UNAVAILABLE>;
  followUpAssistant: Promise<
    Awaited<ReturnType<typeof getMissingRecordsAssistant>>
  >;
  expiringSupplies: Promise<
    Awaited<ReturnType<typeof getExpiringSterileItems>>
  >;
  disinfectantNotices: Promise<DisinfectantNoticeCheck>;
  isOwner: boolean;
  todayLocal: string;
  practitionerId: string | null;
};

const UNAVAILABLE_INTAKE_REVIEW = "intake review";
const UNAVAILABLE_PAYMENT_SETUP = "payment setup";
const UNAVAILABLE_MISSING_RECORDS = "missing records";
const UNAVAILABLE_RECORD_DETAILS = "record details";
const UNAVAILABLE_EXPIRING_SUPPLIES = "expiring supplies";
const UNAVAILABLE_UNPAID = "unpaid balances";
const UNAVAILABLE_DISINFECTANTS = "disinfectant dates";
const STUDIO_ONLY_CHECKS: ReadonlySet<string> = new Set([UNAVAILABLE_PAYMENT_SETUP, UNAVAILABLE_EXPIRING_SUPPLIES, UNAVAILABLE_DISINFECTANTS]);

const EMPTY_PROCEDURE_ACTIONS: ProcedureActionMetrics = {
  reviewedSessions: 0,
  incompleteRecords: 0,
  missingProbeLots: 0,
  aftercareNotMarked: 0,
  recordsMissingDetails: 0,
  detailGaps: [],
};
const EMPTY_FOLLOW_UP_ASSISTANT: Awaited<ReturnType<typeof getMissingRecordsAssistant>> = {
  items: [],
  hasItems: false,
  totalFound: 0,
};

async function settleOrUnavailable<T>(
  promise: Promise<T>,
  fallback: T,
): Promise<{ value: T; unavailable: boolean }> {
  try {
    return { value: await promise, unavailable: false };
  } catch {
    return { value: fallback, unavailable: true };
  }
}

async function resolveNeedsAttentionInput({
  attentionSources,
  staffManaged: staffManagedPromise,
  procedureActions: procedureActionsPromise,
  upcomingVisitClients: upcomingVisitClientsPromise,
  followUpAssistant: followUpAssistantPromise,
  expiringSupplies: expiringSuppliesPromise,
  disinfectantNotices: disinfectantNoticesPromise,
  isOwner,
  todayLocal,
  practitionerId,
}: NeedsAttentionInputs) {
  const [intakesRead, activeServicesCount, paymentStatusRead] =
    await attentionSources;
  const intakesUnavailable = intakesRead === CHECK_UNAVAILABLE;
  const intakesAwaitingReview = intakesUnavailable ? [] : intakesRead;
  const paymentUnavailable = paymentStatusRead === CHECK_UNAVAILABLE;
  const paymentStatus = paymentUnavailable ? null : paymentStatusRead;
  const staffManaged = await staffManagedPromise;
  const procedureActionsRead = await settleOrUnavailable(procedureActionsPromise, EMPTY_PROCEDURE_ACTIONS);
  const procedureActions = procedureActionsRead.value;
  const upcomingVisitClients = await upcomingVisitClientsPromise;
  const followUpAssistantRead = await settleOrUnavailable(followUpAssistantPromise, EMPTY_FOLLOW_UP_ASSISTANT);
  const followUpAssistant = followUpAssistantRead.value;
  const expiringSuppliesRead = await settleOrUnavailable(expiringSuppliesPromise, []);
  const expiringSupplies = expiringSuppliesRead.value;
  const disinfectantRead = await disinfectantNoticesPromise.catch((): DisinfectantNoticeCheck => ({ status: "unavailable" }));
  const disinfectants = disinfectantRead.status === "ok" ? disinfectantRead.alerts : [];

  const dashboardTodo = buildDashboardTodo({
    assistant: followUpAssistant,
    supplies: expiringSupplies,
    disinfectants,
    metrics: procedureActions,
    studio: {
      isOwner,
      intakesAwaitingReviewCount: intakesAwaitingReview.length,
      activeServicesCount,
      paymentStatus,
      staffManaged,
    },
    todayLocal,
  });

  return {
    assistant: followUpAssistant,
    intakesAwaitingReview,
    todo: dashboardTodo,
    unavailableChecks: [
      ...(intakesUnavailable ? [UNAVAILABLE_INTAKE_REVIEW] : []),
      ...(paymentUnavailable ? [UNAVAILABLE_PAYMENT_SETUP] : []),
      ...(followUpAssistantRead.unavailable ? [UNAVAILABLE_MISSING_RECORDS] : []),
      ...(procedureActionsRead.unavailable ? [UNAVAILABLE_RECORD_DETAILS] : []),
      ...(expiringSuppliesRead.unavailable ? [UNAVAILABLE_EXPIRING_SUPPLIES] : []),
      ...(disinfectantRead.status === "unavailable" ? [UNAVAILABLE_DISINFECTANTS] : []),
    ],
    suppliesMayBeCapped: expiringSupplies.length >= EXPIRING_SUPPLIES_LIMIT,
    disinfectantsMayBeCapped: disinfectants.length >= DISINFECTANT_NOTICE_LIMIT,
    recordDetailGaps:
      !practitionerId || !procedureActions.detailGaps
        ? procedureActions.detailGaps
        : procedureActions.detailGaps.filter((g) => g.practitionerId === practitionerId),
    detailsWindow: procedureActions.detailGaps ? PROCEDURE_RECORD_WINDOW : null,
    upcomingVisitClientIds:
      upcomingVisitClients === CHECK_UNAVAILABLE
        ? undefined
        : upcomingVisitClients,
  };
}

type OwnerNeedsInputs = NeedsAttentionInputs & { studioId: string; studioTimezone: string; unpaidAll: boolean; unpaidHrefs: { all: string; recent: string } };

type VisibleNeeds = {
  shown: NeedsAttention;
  unpaid: { windowDays: number | null; notReturned: number; unlisted: number } | null;
  dismissed: DismissedRow[];
  dismissalsEnabled: boolean;
  dismissalsUnavailable: boolean;
  countKnown: boolean;
};
const visibleMemo = new WeakMap<object, Promise<VisibleNeeds>>();

function resolveVisibleNeeds(props: OwnerNeedsInputs): Promise<VisibleNeeds> {
  const hit = visibleMemo.get(props.attentionSources);
  if (hit) return hit;
  const run = (async (): Promise<VisibleNeeds> => {
    const { suppliesMayBeCapped, disinfectantsMayBeCapped, ...input } = await resolveNeedsAttentionInput(props);
    const unpaidRead = props.isOwner && dashboardUnpaidEnabled()
      ? await loadUnpaidAttention({
          studioId: props.studioId,
          studioTimezone: props.studioTimezone,
          viewerIsOwner: true,
          now: new Date(),
          windowDays: props.unpaidAll ? null : UNPAID_DEFAULT_WINDOW_DAYS,
          practitionerId: props.practitionerId,
        }).catch((): { ok: false } => ({ ok: false }))
      : null;
    const model = buildNeedsAttention({
      ...input,
      unavailableChecks: [...input.unavailableChecks, ...(unpaidRead && !unpaidRead.ok ? [UNAVAILABLE_UNPAID] : [])],
      unpaid: unpaidRead?.ok ? unpaidRead.items : undefined,
    });
    const unpaid = unpaidRead?.ok ? { windowDays: unpaidRead.windowDays, notReturned: unpaidRead.notReturned, unlisted: unpaidRead.unlisted } : null;
    const countKnown = !model.unavailableChecks.some((c) => !STUDIO_ONLY_CHECKS.has(c));
    if (!props.isOwner) return { shown: model, unpaid, dismissed: [], dismissalsEnabled: false, dismissalsUnavailable: false, countKnown };
    if (!dashboardDismissalsEnabled()) return { shown: model, unpaid, dismissed: [], dismissalsEnabled: false, dismissalsUnavailable: false, countKnown };
    const read = await loadMyDismissals(props.studioId);
    if (!read.ok) return { shown: model, unpaid, dismissed: [], dismissalsEnabled: true, dismissalsUnavailable: true, countKnown };
    const { shown, dismissed } = applyDismissals(model, read.rows, dismissedUnpaidKeys(unpaidRead?.ok ? unpaidRead.items : [], read.rows));
    await restoreResolvedDismissals(
      props.studioId,
      resolvedStudioDismissalKeys(model, read.rows, { suppliesMayBeCapped, disinfectantsMayBeCapped }),
      read.rows,
    );
    return { shown, unpaid, dismissed, dismissalsEnabled: true, dismissalsUnavailable: false, countKnown };
  })();
  visibleMemo.set(props.attentionSources, run);
  return run;
}

export async function NeedsAttentionSection(props: OwnerNeedsInputs) {
  const v = await resolveVisibleNeeds(props);
  return (
    <NeedsAttentionPanel
      needs={v.shown}
      dismissed={v.dismissed}
      isOwner={props.isOwner}
      dismissalsEnabled={v.dismissalsEnabled}
      dismissalsUnavailable={v.dismissalsUnavailable}
      unpaid={v.unpaid}
      unpaidAll={props.unpaidAll}
      unpaidHrefs={props.unpaidHrefs}
    />
  );
}

export async function loadAttentionCount(props: OwnerNeedsInputs): Promise<{ clients: number; items: number } | null> {
  const v = await resolveVisibleNeeds(props);
  if (!v.countKnown) return null;
  const { clients, items } = headingCount(v.shown);
  return { clients, items };
}

async function HeadingCountValue(props: OwnerNeedsInputs) {
  let text: string;
  try {
    const v = await resolveVisibleNeeds(props);
    const { clients, items } = headingCount(v.shown);
    text = v.countKnown ? `${clients} ${clients === 1 ? "client" : "clients"}, ${items} ${items === 1 ? "item" : "items"}` : "Unavailable";
  } catch {
    text = "Unavailable";
  }
  return (
    <span
      data-testid="needs-attention-heading-count"
      className="rounded-full bg-status-neutral-surface px-2.5 py-0.5 text-xs font-medium text-status-neutral-fg"
    >
      {text}
    </span>
  );
}

export function NeedsAttentionHeadingCount(props: OwnerNeedsInputs) {
  return (
    <Suspense fallback={null}>
      <HeadingCountValue {...props} />
    </Suspense>
  );
}

export function NeedsAttentionSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-live="off"
      data-testid="needs-attention-pending"
      className="flex flex-col gap-2"
    >
      <Skeleton className="h-[59px] w-full" />
      <Skeleton className="h-[59px] w-full" />
      <Skeleton className="h-[60px] w-full" />
    </div>
  );
}
