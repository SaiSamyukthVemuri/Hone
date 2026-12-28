import { Suspense } from "react";
import { AppointmentCheckoutCell } from "@/components/appointment-checkout-cell";
import { PaymentBadge } from "@/components/payment-badge";
import { PendingContainerLink, PendingLink } from "@/components/pending-link";
import { cx } from "@/components/ui/control-base";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { checkoutChartOpenable } from "@/lib/billing/checkout-chart-rule";
import { formatInZone, formatTimeForStudio, type TimeFormat } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { toDisclosureSummary, type DashboardPrepSummary } from "@/lib/dashboard/dashboard-prep-summary";
import { resolveDayNextAction } from "@/lib/dashboard/day-next-action";
import type { NextRosterVisit } from "@/lib/dashboard/next-visit-for-roster";
import { resolveTodayIntakeAction } from "@/lib/dashboard/today-intake";
import { isFinished, type TodayRow as TodayRowFacts } from "@/lib/dashboard/today-list";
import type { TodayWorkflowItem } from "@/lib/dashboard/today-workflow";
import { lengthUnlessNamed } from "@/lib/dashboard/visit-length";
import { shouldOfferPortalLink, type CardOnFileStatus } from "@/lib/payment-methods/card-on-file";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import type { Appointment, AppointmentStatus, Client, ClientIntakeForm, ClientPinnedNote, Service } from "@/lib/types/database";
import { mailtoHref, telHref } from "@/lib/waitlist/reply-contact-pure";
import { VisitPortrait } from "./VisitPortrait";
import { DashboardQuickPin } from "./dashboard-quick-pin";
import { DashboardTreatmentMemory } from "./dashboard-treatment-memory";
import { RowLastTreatment, RowSafetyLines } from "./row-safety-lines";
import { TodayPortalLinkButton } from "./TodayPortalLinkButton";
import { CheckoutWaits, LiveTimePill, NoteForTodayMark, OnceStarted, RowDisclosure, RowToggle, TodayRow } from "./today-row";
import { CardOnFilePill } from "./today-status-pills";
import { NextSessionReminder, UNDER_VISIT_TEXT, VISIT_ACTION_CLASS, VISIT_BODY_WIDTH, VISIT_DUE_CLASS, VISIT_TEXT_WIDTH, VisitActionRow, VisitLinks } from "./visit-actions";

export type TodayAppointment = Pick<
  Appointment,
  | "id"
  | "starts_at"
  | "ends_at"
  | "duration_minutes"
  | "status"
  | "client_id"
> & {
  client: Pick<Client, "id" | "name" | "allergies" | "pronouns" | "email"> & {
    phone?: string | null;
    portrait_image_id?: string | null;
    portrait?: Promise<string | null>;
  } | null;
  service: Pick<Service, "id" | "name" | "modality"> | null;
  practitioner: { id: string; display_name: string | null; color: string } | null;
};

async function BirthdayTodayBadge({ clientId, ids }: { clientId: string; ids: Promise<Set<string>> }) {
  if (!(await ids).has(clientId)) return null;
  return <span className="text-fg-muted">Birthday today</span>;
}

export type AppointmentRowProps = {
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
  cardOnFile: CardOnFileStatus | null;
  portalEnabled: boolean;
  namesPractitioner: boolean;
  tz: string;
  timeFormat: TimeFormat;
};

const CHECKOUT_WAITS: ReadonlySet<AppointmentPaymentState> = new Set(["chargeable", "no_session", "settled_owing"]);

// Constraint: the Checkout in the opened visit goes away at the start, so no window may open from it.
const NEVER_READY = "not started";

const QUIET_ONCE_FINISHED = "font-medium group-data-[finished=true]/visit:text-fg-muted";

function VisitContact({ client, label }: { client: TodayAppointment["client"]; label: string }) {
  const phone = client?.phone && telHref(client.phone);
  const email = client?.email?.trim();
  if (!phone && !email) return null;
  const link = "relative z-10 inline-flex size-11 items-center justify-center rounded-md text-fg-muted hover:bg-surface-sunken hover:text-fg focus-visible:outline-2 pointer-fine:size-8";
  return (
    <div data-visit-contact="" className="relative z-10 flex shrink-0 @max-[34rem]/visit:absolute @max-[34rem]/visit:top-10 @max-[34rem]/visit:left-0">
      {phone && (
        <a className={link} href={phone} title="Call" aria-label={`Call ${label}`}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 fill-none stroke-current" strokeWidth="1.8" strokeLinejoin="round">
            <path d="M4 3h4l2 5-2.5 2.5a16 16 0 0 0 6 6L16 14l5 2v4a1 1 0 0 1-1 1A18 18 0 0 1 3 4a1 1 0 0 1 1-1Z" />
          </svg>
        </a>
      )}
      {email && (
        <a className={link} href={mailtoHref(email)} title="Email" aria-label={`Email ${label}`}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 fill-none stroke-current" strokeWidth="1.8" strokeLinejoin="round">
            <rect x="2" y="4" width="20" height="16" rx="2" />
            <path d="m3 6 9 7 9-7" />
          </svg>
        </a>
      )}
    </div>
  );
}

function nextActionOf({ appt, workflow, prepSummary, historyAsked, linkedSession, hasEnded }: AppointmentRowProps) {
  return resolveDayNextAction({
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
}

const recordsUnavailable = ({ workflow, prepSummary }: AppointmentRowProps) => (workflow?.unavailable ?? false) || prepSummary.unavailable;
const readableHistory = ({ workflow }: AppointmentRowProps) => (workflow && !workflow.unavailable && workflow.hasHistory ? workflow : null);

function checkoutIsDue({ appt, paymentState, hasEnded }: AppointmentRowProps): boolean {
  return appt.status === "completed" ? CHECKOUT_WAITS.has(paymentState) : hasEnded && !isFinished(appt);
}

export function todayRowOf({ appt, isCurrent, viewerId }: AppointmentRowProps, nowMs: number): TodayRowFacts {
  return {
    id: appt.id,
    startsAt: appt.starts_at,
    endsAt: appt.ends_at,
    status: appt.status,
    isMine: Boolean(viewerId && appt.practitioner?.id === viewerId),
    isCurrent,
    isNext: false,
    started: isFinished(appt) || Date.parse(appt.starts_at) <= nowMs,
  };
}

export function AppointmentRow(row: AppointmentRowProps) {
  const { appt, viewerId, todayBirthdayIds, rebookHref, nextVisit, workflow, pinnedNotes, intakeStatus, linkedSession, paymentState, billed, refundReviewedNote, isOwner, prepSummary, cardOnFile, portalEnabled, namesPractitioner, hasEnded, tz, timeFormat } = row;
  const nextAction = nextActionOf(row);
  const history = readableHistory(row);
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
  const chartHref = linkedSession
    ? `/clients/${appt.client_id}/sessions/${linkedSession.sessionId}`
    : appt.status === "confirmed" || appt.status === "completed"
      ? `/clients/${appt.client_id}/sessions/new?appointment_id=${encodeURIComponent(appt.id)}`
      : null;
  // Constraint: starting a colleague's chart is rare, so that link waits in the opened visit.
  const chartsInRow = linkedSession !== null || !appt.practitioner || appt.practitioner.id === viewerId;
  const offerPortalLink = shouldOfferPortalLink(cardOnFile);
  const clientLabel = appt.client ? clientDisplayName(appt.client) : "Client deleted";
  const checkoutFrom = (startsAt: string) => isOwner ? (
    <div data-testid="today-row-checkout" className="min-w-0 empty:hidden [&>div.flex-col]:items-start [&_[data-testid=appointment-not-paid-yet]]:max-sm:hidden">
      <AppointmentCheckoutCell
        appointmentId={appt.id}
        status={appt.status}
        paymentState={paymentState}
        billed={billed}
        refundReviewedNote={refundReviewedNote}
        dashboardStartsAt={startsAt}
        dashboardVisitLabel={serviceName ? `${clientLabel} for ${serviceName} at ${time}` : `${clientLabel} at ${time}`}
        dashboardCardOnFile={cardOnFile}
        dashboardChartOpenable={checkoutChartOpenable({ clientId: appt.client_id, practitionerId: appt.practitioner?.id, modality: appt.service?.modality }, viewerId)}
        buttonClassName={checkoutIsDue(row) ? VISIT_DUE_CLASS : VISIT_ACTION_CLASS}
      />
    </div>
  ) : null;
  const checkout = checkoutFrom(appt.starts_at);
  const checkoutWaits = isOwner && appt.status === "confirmed" && (paymentState === "chargeable" || paymentState === "no_session")
    ? <CheckoutWaits from={time} className={VISIT_ACTION_CLASS} /> : null;
  const finishVisit = nextAction.label === "Finish visit" ? nextAction : null;
  const otherStep = nextAction.href !== chartHref && !finishVisit ? nextAction : null;
  const chip = nextAction.chip ?? (hasEnded && appt.status === "confirmed" ? "Not finished" : null);

  return (
    <TodayRow id={appt.id}>
      <div data-testid="today-row-summary" className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
        <div data-testid="today-row-body" className={cx("relative isolate flex min-h-11 min-w-0 flex-wrap gap-x-3 @min-[34rem]/visit:ml-11 @max-[34rem]/visit:has-[[data-visit-contact]]:min-h-21", VISIT_BODY_WIDTH)}>
          <div className={cx("w-20 flex-none pt-0.5 text-sm tabular-nums text-neutral-700 dark:text-neutral-300", QUIET_ONCE_FINISHED)}>
            <span className="underline underline-offset-2">{time}</span>
            <span className="block text-xs font-normal text-neutral-500" data-testid="today-row-end-time">
              {endTime}
            </span>
          </div>
          <div className={VISIT_TEXT_WIDTH}>
            <div className="flex min-w-0 items-start gap-2 @min-[46rem]/visit:items-center">
              <VisitPortrait client={appt.client} />
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4 max-sm:gap-x-1.5">
                {appt.client ? (
                  <PendingLink
                    href={`/clients/${appt.client.id}`}
                    prefetch={false}
                    pendingLabel="Opening client…"
                    className={cx("z-10 -my-3 min-h-11 min-w-11 max-w-full py-3 text-base pointer-fine:my-0 leading-5 pointer-fine:min-h-0 pointer-fine:min-w-0 pointer-fine:py-0 underline-offset-2 hover:underline", QUIET_ONCE_FINISHED)}
                    data-testid="today-row-client-name"
                  >
                    <span className="block [overflow-wrap:anywhere]">{clientLabel}</span>
                  </PendingLink>
                ) : (
                  <span className={cx("text-base leading-5", QUIET_ONCE_FINISHED)}>{clientLabel}</span>
                )}
                {todayBirthdayIds && (
                  <Suspense fallback={null}>
                    <BirthdayTodayBadge clientId={appt.client_id} ids={todayBirthdayIds} />
                  </Suspense>
                )}
                <LiveTimePill />
                <AppointmentStatusPill status={appt.status} />
                {chip === "Charted" && <span className="text-fg-muted">{chip}</span>}
                {chip && chip !== "Charted" && (
                  <span className="rounded-full bg-warning-surface px-2 py-0.5 font-medium text-warning-fg">
                    {chip}
                  </span>
                )}
                {isOwner && appt.status === "completed" && paymentState === "chargeable" && (
                  <span className="inline-flex sm:hidden"><PaymentBadge testId="today-row-not-paid" label="Not paid yet" /></span>
                )}
                {intakeStatus !== "reviewed" && <IntakePill status={intakeStatus} />}
                {prepSummary.remember && <NoteForTodayMark />}
              </div>
            </div>
            <div data-testid="today-row-service" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm leading-5 text-fg-muted @min-[24rem]/visit:pl-12 @min-[46rem]/visit:pl-0">
              {[serviceName, modality, lengthUnlessNamed(serviceName, appt.duration_minutes)].map((detail, position) =>
                detail && <span key={position} className="min-w-0 break-words [overflow-wrap:anywhere]">{detail}</span>
              )}
              {!namesPractitioner ? null : performerName ? (
                <span className="flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere]">
                  <span
                    aria-hidden
                    className={`inline-block h-2 w-2 rounded-full ${performerColor.bg}`}
                  />
                  <span className="min-w-0 break-words">
                    {performerName}
                  </span>
                </span>
              ) : (
                <span className="text-neutral-400 dark:text-neutral-500">
                  Unassigned
                </span>
              )}
            </div>
            <RowSafetyLines
              pinnedNotes={appt.client ? null : pinnedNotes}
              unavailable={recordsUnavailable(row)}
              allergies={appt.client?.allergies ?? null}
              caution={history?.caution ?? null}
              moreCautions={history?.cautions.slice(1)}
              cautionSource={history?.notesSourceLabel ?? null}
            />
          </div>
          <VisitContact client={appt.client} label={clientLabel} />
          <PendingContainerLink
            href={`/calendar/${appt.id}`}
            pendingLabel="Opening appointment…"
            data-testid="today-row-appointment-link"
            waitingMarkAt="left-[3.75rem] top-5"
            className="absolute! inset-0 rounded-sm"
          >
            <span className="sr-only">Open appointment for {clientLabel} at {time}</span>
          </PendingContainerLink>
        </div>
        {appt.client && (
          <div className={cx("min-w-0 basis-full sm:order-1 @min-[34rem]/visit:pl-[8.5rem]", UNDER_VISIT_TEXT)}>
            <DashboardQuickPin
              clientId={appt.client_id}
              clientName={clientLabel}
              pinnedNotes={(pinnedNotes ?? []).map(({ id, text, created_by_practitioner_id }) => ({ id, text, created_by_practitioner_id }))}
              viewer={{ isOwner, practitionerId: viewerId }}
            />
          </div>
        )}
        <VisitActionRow
          checkout={checkout && <OnceStarted otherwise={checkoutWaits}>{checkout}</OnceStarted>}
          chartHref={chartsInRow ? chartHref : null}
          finishVisit={isOwner ? null : finishVisit}
          more={<RowToggle client={clientLabel} time={time} />}
        />
      </div>
      <RowDisclosure controlled testId="today-row-details">
        <div className="flex min-w-0 flex-col gap-2 pt-2 sm:pl-[5.75rem] @min-[34rem]/visit:pl-[8.5rem]">
          {prepSummary.remember && <NextSessionReminder note={prepSummary.remember} />}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4">
            {isOwner && <CardOnFilePill status={cardOnFile} />}
            {intakeStatus === "reviewed" && <IntakePill status={intakeStatus} />}
            {workflow && !workflow.unavailable && !workflow.hasHistory && !prepSummary.hasTreatment && !prepSummary.unavailable && (
              <span className="text-neutral-500">No charted treatments</span>
            )}
            {workflow?.missingRecords.map((record) => (
              <span key={record} data-testid="missing-record-chip" className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">{record}</span>
            ))}
          </div>
          {(prepSummary.hasTreatment || prepSummary.unavailable) && (
            <div>
              <RowLastTreatment summary={prepSummary.hasTreatment ? prepSummary.compactSummary : null} />
              <DashboardTreatmentMemory
                appointmentId={appt.id}
                clientId={appt.client_id}
                clientName={appt.client ? clientDisplayName(appt.client) : "this client"}
                timeZone={tz}
                summary={toDisclosureSummary(prepSummary)}
              />
            </div>
          )}
          {nextVisit === "unavailable" ? (
            <p className="text-xs text-fg-muted">Couldn’t load upcoming sessions</p>
          ) : nextVisit && (
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs leading-5 text-fg-muted">
              <span className="font-medium">Upcoming session</span>
              <PendingLink href={`/calendar/${nextVisit.id}`} pendingLabel="Opening appointment…" className="min-w-0 [overflow-wrap:anywhere]">
                <span className="underline underline-offset-2">
                  {formatInZone(new Date(nextVisit.starts_at), tz, "en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })} at{" "}
                  <span className="inline-block">{formatTimeForStudio(new Date(nextVisit.starts_at), tz, timeFormat)}</span>
                </span>
                <span className="flex flex-wrap gap-x-2">
                  {nextVisit.service?.name && <span>{nextVisit.service.name}</span>}
                  {lengthUnlessNamed(nextVisit.service?.name, nextVisit.duration_minutes)}
                  {nextVisit.practitioner?.display_name && <span>{nextVisit.practitioner.display_name}</span>}
                </span>
              </PendingLink>
            </div>
          )}
          <VisitLinks
            checkout={checkout && <OnceStarted otherwise={checkoutWaits ? null : checkoutFrom(NEVER_READY)}>{null}</OnceStarted>}
            chartHref={chartsInRow ? null : chartHref}
            rebookHref={rebookHref}
            clientHref={appt.client ? `/clients/${appt.client_id}` : undefined}
            nextAction={isOwner && finishVisit ? finishVisit : otherStep}
            consultation={{
              href: `/clients/${appt.client_id}?tab=notes`,
              label: "Notes",
            }}
            intake={intakeAction}
          >
            {offerPortalLink && (
              <TodayPortalLinkButton
                clientId={appt.client_id}
                clientHasEmail={!!appt.client?.email?.trim()}
                portalEnabled={portalEnabled}
              />
            )}
          </VisitLinks>
        </div>
      </RowDisclosure>
    </TodayRow>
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
        "text-fg-muted",
    },
    no_show: {
      label: "No-show",
      classes:
        "bg-warning-surface text-warning-fg dark:bg-amber-900/40 dark:text-amber-200",
    },
    cancelled: {
      label: "Cancelled",
      classes:
        "text-fg-muted",
    },
  };
  const v = variant[status as "completed" | "no_show" | "cancelled"];
  if (!v) return null;
  return (
    <span
      className={`text-xs ${v.classes}`}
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
      <span className="text-fg-muted">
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
