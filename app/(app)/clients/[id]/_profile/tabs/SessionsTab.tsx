import type { ComponentProps } from "react";
import { BookingAttributionLine } from "@/components/appointment/booking-attribution";
import { ClientAppointmentTimeline } from "@/components/client-appointment-timeline";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { FromLastVisitForToday, hasFromLastVisitContent } from "@/components/last-session-summary";
import { PendingLink } from "@/components/pending-link";
import { PROFILE_TEXT_ACTION, ProfilePanel } from "@/components/profile-panel";
import { ElectrolysisEntryList, LaserEntryList } from "@/components/session-timeline";
import { TreatmentTimeCard } from "@/components/treatment-time-card";
import { buttonClasses } from "@/components/ui/button";
import { CONTROL_COMPACT_FINE_POINTER, FOCUS_RING, cx } from "@/components/ui/control-base";
import { formatReceiptAmount } from "@/lib/billing/receipt-document";
import { receiptViewHref, recordedPaymentReceiptViewHref } from "@/lib/billing/receipt-view-href";
import { formatTimeForStudio, type TimeFormat } from "@/lib/booking/tz";
import { formatStudioDate } from "@/lib/clients/last-visit";
import type { AppointmentAttribution } from "@/lib/appointments/booking-attribution";
import { apilusModalityLabel } from "@/lib/constants";
import { buildLastSessionSummary, type ClinicalSummaryBlock, type LastSessionSummary } from "@/lib/sessions/clinical-summary";
import type { MachineSetupRead } from "@/lib/sessions/machine-setup-line";
import { reactionLabelsFromChips } from "@/lib/sessions/reaction-unified";
import { sessionPerformerName, sessionRecordedByName, type AttributionPractitioner } from "@/lib/supabase/queries";
import { formatMinutes } from "@/lib/treatment-time/format";
import type { TimelineAttachments, TimelinePage, TimelineReceipt, TimelineRow } from "./session-timeline-data";

type Props = {
  clientId: string;
  timeZone: string;
  timeFormat: TimeFormat;
  isOwner: boolean;
  formatPrice: (cents: number) => string;
  treatmentTime: ComponentProps<typeof TreatmentTimeCard>;
  clinicalHistoryUnavailable: boolean;
  preClientWatchPlan: LastSessionSummary | null;
  timeline: TimelinePage;
  attachments: TimelineAttachments | null;
  blocksBySession: ReadonlyMap<string, readonly ClinicalSummaryBlock[]>;
  machineSetups: ReadonlyMap<string, MachineSetupRead>;
  attributionRoster: ReadonlyArray<AttributionPractitioner>;
  bookingAttribution?: ReadonlyMap<string, AppointmentAttribution> | null;
};

const SESSION_STATUS = {
  draft: { label: "Draft", classes: "bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-200" },
  finalized: { label: "Finalized", classes: "bg-emerald-100 text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-200" },
  void: { label: "Voided", classes: "bg-surface-sunken text-fg-muted" },
  needsCharting: { label: "Needs charting", classes: "bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-200" },
} as const;

const TIMELINE_TEXT_ACTION = cx(PROFILE_TEXT_ACTION, CONTROL_COMPACT_FINE_POINTER);

function timelineReceiptHref(clientId: string, receipt: TimelineReceipt, sessionId: string | undefined): string {
  return receipt.source === "charge_attempt"
    ? receiptViewHref(clientId, receipt.id, sessionId)
    : recordedPaymentReceiptViewHref(clientId, receipt, sessionId);
}

function unique(values: Array<string | null | undefined>): string[] {
  const cleaned = values.flatMap((value) => value?.trim() || []);
  return [...new Set(cleaned)];
}

function Fact({ label, lines, fallback }: { label: string; lines: string[]; fallback: string }) {
  return (
    <div className="min-w-0">
      <dt className="mb-1 text-[11px] font-medium text-fg-muted">{label}</dt>
      <dd className="text-sm leading-snug text-fg [overflow-wrap:anywhere]">
        {lines.length > 0 ? lines.map((line) => <span className="block" key={line}>{line}</span>) : fallback}
      </dd>
    </div>
  );
}

function TreatmentRow({ row, props }: { row: TimelineRow; props: Props }) {
  const { clientId, timeZone, timeFormat, attributionRoster, blocksBySession, machineSetups, attachments, isOwner } = props;
  const { session, appointment } = row;
  const blocks = session ? blocksBySession.get(session.id) ?? [] : [];
  const legacyEntries = session?.electrolysis_entries.filter((entry) => !entry.block_id) ?? [];
  const laserEntries = session?.laser_entries ?? [];
  const summary = buildLastSessionSummary({ blocks, machineSetups, nextSessionNote: null });
  const areaNames = unique([
    ...summary.areas.map((area) => area.name),
    ...legacyEntries.flatMap((entry) => entry.areas?.length ? entry.areas : [entry.area]),
    ...laserEntries.map((entry) => entry.zone),
  ]);
  const settings = unique([
    ...summary.areas.map((area) => {
      const line = [area.settingsLine, area.probeLine].filter(Boolean).join(" · ");
      return line && summary.areas.length > 1 ? `${area.name} · ${line}` : line;
    }),
    ...legacyEntries.map((entry) => [
      entry.apilus_modality ? apilusModalityLabel(entry.apilus_modality) : null,
      entry.energy_level != null ? `EL ${entry.energy_level}` : null,
      entry.machine_frequency,
    ].filter(Boolean).join(" · ")),
    ...laserEntries.map(({ equipment_params }) => {
      const { fluence, pulse_width, spot_size } = equipment_params ?? {};
      return [
        typeof fluence === "string" && fluence ? `Fluence ${fluence}` : null,
        typeof pulse_width === "string" && pulse_width ? `Pulse ${pulse_width}` : null,
        typeof spot_size === "string" && spot_size ? `Spot ${spot_size}` : null,
      ].filter(Boolean).join(" · ");
    }),
  ]);
  const responses = unique([
    ...summary.areas.map((area) => {
      const response = [area.toleranceLine, area.reactionLine].filter(Boolean).join(" · ");
      return response && summary.areas.length > 1 ? `${area.name} · ${response}` : response;
    }),
    ...legacyEntries.flatMap((entry) => reactionLabelsFromChips(entry.observation_chips)),
    ...laserEntries.flatMap((entry) => [entry.observation_notes, entry.ejection_results]),
  ]);
  const timed = [...blocks, ...legacyEntries].flatMap(({ minutes_performed }) =>
    minutes_performed !== null && Number.isFinite(minutes_performed) && minutes_performed >= 0 ? [minutes_performed] : [],
  );
  const started = Date.parse(row.started_at);
  const actualMinutes = elapsedMinutes(row.started_at, session?.ended_at);
  const scheduledMinutes = elapsedMinutes(appointment?.starts_at, appointment?.ends_at);
  const duration = timed.length > 0 ? formatMinutes(timed.reduce((sum, minutes) => sum + minutes, 0))
    : actualMinutes !== null ? formatMinutes(actualMinutes)
      : scheduledMinutes !== null ? `${formatMinutes(scheduledMinutes)} scheduled` : null;
  const attribution = session ?? (appointment?.practitioner_id ? {
    practitioner_id: appointment.practitioner_id, performed_by_practitioner_id: null,
  } : null);
  const performer = attribution ? sessionPerformerName(attribution, attributionRoster) : null;
  const recorder = session ? sessionRecordedByName(session, attributionRoster) : null;
  const modality = session?.modality ?? appointment?.service_modality;
  const kind = modality === "electrolysis" ? "Electrolysis" : modality === "laser" ? "Laser" : null;
  const title = appointment?.service_name ?? kind ?? "Treatment appointment";
  const status = SESSION_STATUS[session?.record_status ?? (session ? "draft" : "needsCharting")];
  const chartHref = session ? `/clients/${clientId}/sessions/${session.id}`
    : `/clients/${clientId}/sessions/new?appointment_id=${encodeURIComponent(row.id)}`;
  const chartLabel = session ? session.record_status === "draft" ? "Resume chart" : "Open chart" : "Chart session";
  const attachmentCount = session && attachments?.photos ? attachments.photos.get(session.id) ?? 0 : null;
  const appointmentId = session?.appointment_id ?? appointment?.id;
  const cardPayments = session && isOwner ? attachments?.payments?.cards?.get(session.id) ?? [] : [];
  const visitPayments = row.showVisitPayments && appointmentId && isOwner ? attachments?.payments?.visits?.get(appointmentId) ?? [] : [];
  const unavailablePayments = isOwner && ((session && attachments?.payments?.cards === null)
    || (row.showVisitPayments && attachments?.payments?.visits === null));
  const recordedPrice = isOwner && session?.price_paid_cents != null ? props.formatPrice(session.price_paid_cents) : null;
  const entryCount = (session?.electrolysis_entries.length ?? 0) + laserEntries.length;
  const clinicalFallback = props.clinicalHistoryUnavailable ? "Unavailable" : "Not recorded";

  return (
    <li data-testid="session-timeline-row" className="grid min-w-0 gap-2 sm:grid-cols-[112px_minmax(0,1fr)] sm:gap-4">
      <div className="flex items-baseline gap-2 sm:flex-col sm:gap-0 sm:pt-4">
        <time dateTime={row.started_at} className="text-sm font-semibold text-fg">{formatStudioDate(row.started_at, timeZone)}</time>
        {Number.isFinite(started) && <span className="text-xs text-fg-muted">{formatTimeForStudio(new Date(started), timeZone, timeFormat)}</span>}
      </div>
      <article className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
        <header className="flex flex-wrap items-start justify-between gap-2 px-4 py-3.5">
          <div className="min-w-0">
            <h3 className="text-base font-semibold leading-tight text-fg [overflow-wrap:anywhere]">{title}</h3>
            <p className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-fg-muted">
              {kind && kind !== title && <span>{kind}</span>}
              {duration && <span className="whitespace-nowrap">{duration}</span>}
              {performer && <span>{performer}</span>}
              {recorder && <span>Recorded by {recorder}</span>}
            </p>
            {appointmentId && <BookingAttributionLine attribution={props.bookingAttribution?.get(appointmentId)} className="mt-1" />}
            {session?.record_origin === "legacy" && (
              <p className="mt-1 text-xs text-fg-muted">
                Legacy record{session.legacy_classification === "ambiguous" ? " · Completion unverified" : ""}
              </p>
            )}
          </div>
          <span className={cx("rounded-full px-2.5 py-1 text-xs font-medium", status.classes)}>{status.label}</span>
        </header>
        {session && (
          <dl className="grid gap-3 border-t border-line px-4 py-3.5 md:grid-cols-2 xl:grid-cols-3">
            <Fact label="Treatment areas" lines={areaNames.length ? [areaNames.join(" · ")] : []} fallback={clinicalFallback} />
            <Fact label="Machine settings" lines={settings} fallback={clinicalFallback} />
            <Fact label="Treatment response" lines={responses} fallback={clinicalFallback} />
          </dl>
        )}
        {session && entryCount > 0 && (
          <details className="border-t border-line px-4">
            <summary className={cx("min-h-[44px] cursor-pointer py-3 text-xs font-medium text-fg-muted", FOCUS_RING)}>
              Recorded entries ({entryCount})
            </summary>
            <div className="pb-3">
              {session.modality === "electrolysis" ? <ElectrolysisEntryList entries={session.electrolysis_entries} />
                : <LaserEntryList entries={session.laser_entries} />}
            </div>
          </details>
        )}
        {(cardPayments.length > 0 || visitPayments.length > 0 || unavailablePayments || recordedPrice) && (
          <div className="border-t border-line px-4 py-2 text-sm" data-testid="session-timeline-payments">
            {[...cardPayments, ...visitPayments].map((payment) => (
              <div key={payment.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-fg-muted">{payment.label}</span>
                {payment.amount && <span className="whitespace-nowrap font-medium tabular-nums text-fg">
                  {formatReceiptAmount(payment.amount.cents, payment.amount.currency)}
                </span>}
                {payment.receipt && (
                  <PendingLink href={timelineReceiptHref(clientId, payment.receipt, session?.id)} className={TIMELINE_TEXT_ACTION} pendingLabel="Opening the receipt…">View receipt</PendingLink>
                )}
                {payment.outstanding && <span className="text-xs text-fg-muted">Outstanding, not a receipt</span>}
              </div>
            ))}
            {cardPayments.length === 0 && visitPayments.length === 0 && recordedPrice && (
              <p className="py-2 text-fg-muted">Recorded session price <span className="font-medium text-fg">{recordedPrice}</span></p>
            )}
            {unavailablePayments && <p className="py-2 text-xs text-fg-muted">Some payment details are unavailable.</p>}
          </div>
        )}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-3">
            {session && attachmentCount !== null && attachmentCount > 0 && (
              <PendingLink href={`/clients/${clientId}?tab=photos&photo_session=${encodeURIComponent(session.id)}`} className={TIMELINE_TEXT_ACTION} pendingLabel="Opening session photos…">
                {attachmentCount} {attachmentCount === 1 ? "photo" : "photos"}
              </PendingLink>
            )}
            {session && attachmentCount === 0 && <span className="text-xs text-fg-muted">No photos</span>}
            {session && attachmentCount === null && <span className="text-xs text-fg-muted">Photo count unavailable</span>}
            {appointment?.postcare_email_sent_at && (
              <span className="text-xs text-fg-muted">
                Postcare sent {formatStudioDate(appointment.postcare_email_sent_at, timeZone)}
                {appointment.postcare_email_send_attempts > 1 ? ` · ${appointment.postcare_email_send_attempts} attempts` : ""}
              </span>
            )}
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {appointment && <PendingLink href={`/calendar/${appointment.id}`} className={TIMELINE_TEXT_ACTION} pendingLabel="Opening the appointment…">Open appointment</PendingLink>}
            <PendingLink href={chartHref} className={buttonClasses({ variant: "secondary", className: CONTROL_COMPACT_FINE_POINTER })} pendingLabel="Opening session…">{chartLabel}</PendingLink>
          </div>
        </footer>
      </article>
    </li>
  );
}

function elapsedMinutes(start: string | null | undefined, end: string | null | undefined): number | null {
  const started = Date.parse(start ?? "");
  const ended = Date.parse(end ?? "");
  return Number.isFinite(started) && ended > started ? Math.round((ended - started) / 60_000) : null;
}

export function SessionsTab(props: Props) {
  const { clientId, treatmentTime, timeline, clinicalHistoryUnavailable, preClientWatchPlan } = props;
  const pageHref = (page: number) => `/clients/${clientId}?tab=sessions&sessions_page=${page}#sessions-timeline-heading`;
  return (
    <div data-testid="profile-sessions-tab" className="flex w-full min-w-0 flex-col gap-5">
      <TreatmentTimeCard {...treatmentTime} />
      {preClientWatchPlan && hasFromLastVisitContent(preClientWatchPlan) && <FromLastVisitForToday summary={preClientWatchPlan} />}
      <section aria-labelledby="sessions-timeline-heading" data-testid="sessions-treatment-timeline" className="grid min-w-0 gap-3">
        <h2 id="sessions-timeline-heading" className="text-lg font-semibold tracking-tight text-fg">Treatment timeline</h2>
        {clinicalHistoryUnavailable && <ClinicalUnavailableNotice testId="sessions-treatment-timeline-unavailable" />}
        {timeline.rows.length > 0 ? (
          <ol className="grid gap-3.5">{timeline.rows.map((row) => <TreatmentRow key={row.session ? `chart:${row.id}` : `visit:${row.id}`} row={row} props={props} />)}</ol>
        ) : !clinicalHistoryUnavailable && (
          <ProfilePanel title="No treatments recorded yet" />
        )}
        {timeline.pages > 1 && (
          <nav aria-label="Treatment timeline pages" className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
            <span>Page {timeline.page} of {timeline.pages}</span>
            <div className="flex flex-wrap gap-2">
              {timeline.page > 1 && <PendingLink className={buttonClasses({ variant: "secondary" })} href={pageHref(timeline.page - 1)} pendingLabel="Opening treatment timeline page…">Newer visits</PendingLink>}
              {timeline.page < timeline.pages && <PendingLink className={buttonClasses({ variant: "secondary" })} href={pageHref(timeline.page + 1)} pendingLabel="Opening treatment timeline page…">Earlier visits</PendingLink>}
            </div>
          </nav>
        )}
      </section>
      {timeline.otherAppointments.length > 0 && <ClientAppointmentTimeline clientId={clientId} rows={timeline.otherAppointments} attribution={props.bookingAttribution} canEdit={props.isOwner} />}
    </div>
  );
}
