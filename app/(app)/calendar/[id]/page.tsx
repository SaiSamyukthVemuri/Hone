import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { otherStudioRecordOrNotFound } from "@/components/other-studio-record-notice";
import { getPinnedNotesForClient } from "@/lib/client-pinned-notes/queries";
import { getClientTags } from "@/lib/client-tags/queries";
import { getLatestIntakeForClient } from "@/lib/intake/queries";
import { practitionerIntakeReviewHref } from "@/lib/dashboard/today-intake";
import { getTreatmentPlansForClient } from "@/lib/treatment-plans/queries";
import { FITZPATRICK_TYPES } from "@/lib/constants";
import { referralSourceLabel } from "@/lib/booking/referral-source";
import { resolveTimeFormat } from "@/lib/booking/tz";
import { MoveAppointmentButton } from "../MoveAppointmentButton";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { loadLastChartedTreatmentForClient } from "@/lib/sessions/last-treatment-loader";
import {
  buildAppointmentPrepMemory,
  prepMemoryInputFromTreatment,
  buildPrepProvenanceModel,
  type AppointmentPrepMemory,
  type PrepNarrativeRenderItem,
} from "@/lib/sessions/appointment-prep-memory";
import type { AppointmentPrepLoad } from "@/lib/sessions/last-treatment-loader";
import { AppointmentPrepMemoryCard } from "@/components/appointment-prep-memory-card";
import { ConsultationNotesCard } from "@/components/consultation-notes-card";
import { getClinicalNotesSummary } from "@/lib/clinical-notes/queries";
import { PinnedNotesReadonly } from "@/components/pinned-notes-readonly";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { AppointmentLifecycleActions } from "../AppointmentLifecycleActions";
import { canCompleteAppointment } from "@/lib/appointments/completion-authority";
import { pickChartSession } from "@/lib/sessions/appointment-chart-session";
import { SectionLabel } from "@/components/ui/section-label";
import { canHandOverAppointment, canMarkReadyForCheckout } from "@/lib/appointments/handover";
import {
  loadHandoverLog,
  loadHandoverTeammates,
  loadPractitionerNames,
  loadReadyForCheckoutMarks,
} from "@/lib/appointments/handover-queries";
import { HandoverForm, ReadyForCheckoutButton } from "@/components/appointment/handover-controls";
import { randomUUID } from "node:crypto";
import { AppointmentOutcomeRepair } from "../AppointmentOutcomeRepair";
import { AppointmentNotesEditor } from "../AppointmentNotesEditor";
import { loadAppointmentRepairStateAction } from "../appointment-repair-actions";
import type {
  RevertibleStatus,
  AppointmentRepairState,
} from "../appointment-repair-contract";
import { AppointmentCheckoutCell } from "@/components/appointment-checkout-cell";
import { getAppointmentPaymentStates, isBilledVisit } from "@/lib/billing/appointment-payment-state";
import { calendarReturnHref } from "../calendar-return";
import { PractitionerCancelForm } from "../PractitionerCancelForm";
import { PostcareSendButton } from "../PostcareSendButton";
import { PostcareSection } from "@/components/appointment/postcare-section";
import { buildPostcareEmail } from "@/lib/email/templates/postcare";
import { ManualFeeChargeCard } from "./ManualFeeChargeCard";
import { projectFeeEligibility } from "@/lib/billing/manual-fee-card-view";
import { CONTROL_MIN_TOUCH, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { getManualFeeChargeEligibility } from "@/lib/billing/manual-fee-eligibility";
import {
  appointmentDisplayStatus,
  type AppointmentDisplayStatus,
} from "../appointment-display-status";
import type {
  Appointment,
  Client,
  ClientIntakeForm,
  ClientTag,
  Practitioner,
  Service,
  Session,
  TreatmentPlan,
} from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

type ClientBriefing = Pick<
  Client,
  | "id"
  | "name"
  | "email"
  | "phone"
  | "pronouns"
  | "allergies"
  | "fitzpatrick_type"
  | "skin_notes"
>;

type Joined = Appointment & {
  client: ClientBriefing | null;
  service: Pick<
    Service,
    "id" | "name" | "default_duration_minutes" | "modality"
  > | null;
  practitioner: Pick<Practitioner, "id" | "display_name" | "color"> | null;
};

function fitzpatrickLabel(value: number | null): string | null {
  if (value == null) return null;
  const match = FITZPATRICK_TYPES.find((f) => f.value === value);
  return match ? match.label : `Type ${value}`;
}

export default async function AppointmentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    view?: string | string[];
    day?: string | string[];
    week?: string | string[];
    month?: string | string[];
    cancelled?: string | string[];
  }>;
}) {
  const { id } = await params;
  const backHref = calendarReturnHref(await searchParams);
  const justCancelled = (await searchParams).cancelled === "1";
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const isOwner = practitioner.role === "owner";
  const supabase = await createClient();

  const { data, error } = await readWithPreferredName((includePreferred) =>
    supabase
      .from("appointments")
      .select(
        `*, client:clients(id, name, ${preferredNameColumn(includePreferred)}email, phone, pronouns, allergies, fitzpatrick_type, skin_notes), service:services(id, name, default_duration_minutes, modality), practitioner:practitioners!appointments_practitioner_same_studio_fk(id, display_name, color)`,
      )
      .eq("id", id)
      .eq("studio_id", studio.id)
      .maybeSingle<Joined>(),
  );
  if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  if (!data) return otherStudioRecordOrNotFound("appointment", id, studio.id);
  const storedClientName = data.client?.name ?? "";
  if (data.client) {
    const { preferred_name: preferredName, ...rest } = data.client as typeof data.client & { preferred_name?: string | null };
    data.client = { ...rest, name: clientDisplayName({ name: rest.name, preferred_name: preferredName }) };
  }

  const clientWave = data.client
    ? (() => {
        const clientId = data.client.id;
        const wave = Promise.all([
          getPinnedNotesForClient(studio.id, clientId),
          getClientTags(studio.id, clientId),
          getLatestIntakeForClient(studio.id, clientId),
          getTreatmentPlansForClient(studio.id, clientId),
          loadLastChartedTreatmentForClient({
            studioId: studio.id,
            clientId,
            before: data.starts_at,
            excludeAppointmentId: id,
          }),
          supabase
            .from("sessions")
            .select("id, started_at, modality, practitioner_id")
            .eq("studio_id", studio.id)
            .eq("client_id", clientId)
            .eq("appointment_id", id)
            .is("deleted_at", null)
            .order("started_at", { ascending: false })
            .limit(20),
          getClinicalNotesSummary(clientId),
        ]);
        wave.catch(() => undefined);
        return wave;
      })()
    : null;

  const isCancelled = data.status === "cancelled";

  type CancellationAuditDetails = {
    source?: string;
    reason?: string;
    reason_label?: string;
    note?: string;
    follow_up_allowed?: boolean;
  };
  let cancellationInsight: CancellationAuditDetails | null = null;
  if (isCancelled) {
    const { data: auditRow } = await supabase
      .from("appointment_audit")
      .select("details")
      .eq("appointment_id", id)
      .eq("action", "cancelled")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ details: CancellationAuditDetails | null }>();
    cancellationInsight = auditRow?.details ?? null;
  }

  let cancelledQuicklyMinutes: number | null = null;
  if (isCancelled && data.cancelled_at && data.created_at) {
    const createdMs = new Date(data.created_at).getTime();
    const cancelledMs = new Date(data.cancelled_at).getTime();
    if (Number.isFinite(createdMs) && Number.isFinite(cancelledMs)) {
      const deltaMin = Math.round((cancelledMs - createdMs) / 60000);
      if (deltaMin >= 0 && deltaMin <= 15) {
        cancelledQuicklyMinutes = deltaMin;
      }
    }
  }

  const showManualFeeCard =
    isOwner && (data.status === "cancelled" || data.status === "no_show");
  const manualFeeLateCancel = showManualFeeCard
    ? await getManualFeeChargeEligibility({
        studioId: studio.id,
        appointmentId: id,
        chargeType: "late_cancel",
      })
    : null;
  const manualFeeNoShow = showManualFeeCard
    ? await getManualFeeChargeEligibility({
        studioId: studio.id,
        appointmentId: id,
        chargeType: "no_show",
      })
    : null;

  const typedStatus = data.status as
    | "confirmed"
    | "completed"
    | "cancelled"
    | "no_show";

  const checkoutStates =
    isOwner && typedStatus === "completed"
      ? await getAppointmentPaymentStates(studio.id, [id], studio.timezone, isOwner)
      : null;
  const checkoutPaymentState = checkoutStates ? (checkoutStates.get(id) ?? "unavailable") : "no_session";
  const checkoutBilled = checkoutStates ? isBilledVisit(checkoutStates, id) : false;

  const startsAtMs = new Date(data.starts_at).getTime();
  const isCancelable =
    typedStatus === "confirmed"
    && Number.isFinite(startsAtMs)
    && startsAtMs > Date.now();

  const displayStatus = appointmentDisplayStatus(data.status, data.ends_at);

  const isTerminalOutcome =
    typedStatus === "completed"
    || typedStatus === "no_show"
    || typedStatus === "cancelled";
  const repairState: AppointmentRepairState | null =
    isOwner && isTerminalOutcome
      ? await loadAppointmentRepairStateAction(id)
      : null;

  let pinnedNotes: Awaited<ReturnType<typeof getPinnedNotesForClient>> = [];
  let tags: ClientTag[] = [];
  let intake: ClientIntakeForm | null = null;
  let treatmentPlans: Awaited<
    ReturnType<typeof getTreatmentPlansForClient>
  > = [];
  let prepMemory: AppointmentPrepMemory | null = null;
  let prepUnavailable = false;
  let prepNarrative: AppointmentPrepLoad["narrative"] = {
    plan: null,
    legacySessionNotes: null,
  };
  let linkedSession: Pick<Session, "id" | "started_at" | "modality"> | null =
    null;
  let otherAppointmentSessions: Array<Pick<Session, "id" | "started_at" | "modality"> & { practitionerId: string | null }> = [];
  let clinicalNotesSummary: Awaited<
    ReturnType<typeof getClinicalNotesSummary>
  > | null = null;

  if (data.client && clientWave) {
    const [
      pinnedRes,
      tagsRes,
      intakeRes,
      plansRes,
      lastTreatment,
      linkedSessionRes,
      clinicalNotesRes,
    ] = await clientWave;

    pinnedNotes = pinnedRes;
    tags = tagsRes;
    intake = intakeRes;
    treatmentPlans = plansRes;
    if (linkedSessionRes.error) {
      throw new Error(
        `Failed to load linked session: ${dbErrorCode(linkedSessionRes.error)}`,
      );
    }
    const appointmentSessions = ((linkedSessionRes.data ?? []) as Array<
      Pick<Session, "id" | "started_at" | "modality"> & { practitioner_id: string | null }
    >).map((r) => ({ ...r, practitionerId: r.practitioner_id, startedAt: r.started_at }));
    const chosen = pickChartSession(appointmentSessions, data.practitioner_id ?? null, data.status);
    linkedSession = chosen ? { id: chosen.id, started_at: chosen.started_at, modality: chosen.modality } : null;
    otherAppointmentSessions = appointmentSessions
      .filter((r) => r.id !== chosen?.id)
      .map((r) => ({ id: r.id, started_at: r.started_at, modality: r.modality, practitionerId: r.practitionerId }));

    clinicalNotesSummary = clinicalNotesRes;

    prepUnavailable = lastTreatment.unavailable;
    prepNarrative = lastTreatment.narrative;
    if (lastTreatment.treatment) {
      const selected = lastTreatment.treatment;
      prepMemory = buildAppointmentPrepMemory(
        prepMemoryInputFromTreatment(selected),
      );
    }
  }

  const activePlans = treatmentPlans.filter((p) => p.status === "active");
  const fitzpatrick = fitzpatrickLabel(data.client?.fitzpatrick_type ?? null);

  const viewer = { id: practitioner.id, role: practitioner.role };
  const apptAssignment = { practitionerId: data.practitioner_id ?? null, status: typedStatus };
  const showHandover = practitioner.active && canHandOverAppointment(viewer, apptAssignment);
  const [handoverTeammates, readyMarks, handoverLog, practitionerNames] = await Promise.all([
    showHandover
      ? loadHandoverTeammates(supabase, studio.id, { practitionerId: data.practitioner_id ?? null, serviceId: data.service_id ?? null })
      : Promise.resolve(null),
    typedStatus === "completed" ? loadReadyForCheckoutMarks(supabase, studio.id, [id]) : Promise.resolve(new Map()),
    isOwner ? loadHandoverLog(supabase, studio.id, id) : Promise.resolve([]),
    loadPractitionerNames(supabase, studio.id),
  ]);
  const readyMark = readyMarks.get(id) ?? null;
  const nameOf = (pid: string | null) => (pid ? practitionerNames.get(pid) ?? "A teammate" : "No one");

  return (
    <div className="flex flex-col gap-6">
      <Link
        href={backHref}
        className={cx(CONTROL_MIN_TOUCH, "self-start text-sm text-neutral-500", TEXT_LINK_FEEDBACK)}
      >
        ← Calendar
      </Link>

      {isCancelled && justCancelled ? (
        <p
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200"
        >
          Appointment cancelled.
        </p>
      ) : null}

      <StatusHeader
        serviceName={data.service?.name ?? "Appointment"}
        startsAt={data.starts_at}
        durationMinutes={data.duration_minutes}
        practitioner={data.practitioner}
        displayStatus={displayStatus}
      />

      {data.client && data.service && (
        <div>
          <PendingLink
            href={`/calendar?view=week&rebook=${encodeURIComponent(id)}`}
            prefetch={false}
            className={buttonClasses({ size: "sm" })}
            pendingLabel="Opening calendar…"
          >
            Rebook this client
          </PendingLink>
        </div>
      )}

      <PinnedNotesReadonly notes={pinnedNotes} />

      {data.client?.allergies && (
        <section
          className="rounded-lg border-l-4 border-rose-400 bg-rose-50 px-5 py-4 dark:border-rose-500 dark:bg-rose-950/30"
          aria-label="Allergies"
        >
          <h2 className="text-xs font-semibold uppercase tracking-wider text-rose-900 dark:text-rose-200">
            Allergies
          </h2>
          <p className="mt-2 whitespace-pre-wrap text-sm text-rose-950 dark:text-rose-100">
            {data.client.allergies}
          </p>
        </section>
      )}

      <ClientBriefingCard
        client={data.client}
        tags={tags}
        intake={intake}
        fitzpatrick={fitzpatrick}
        appointmentId={id}
      />

      <LastTreatmentSection
        memory={prepMemory}
        unavailable={prepUnavailable}
        narrative={prepNarrative}
        clientId={data.client?.id ?? null}
      />

      {
}
      {
}
      {!isCancelled && typedStatus !== "completed" && (
        <ChartSessionCard
          appointmentId={id}
          clientId={data.client?.id ?? null}
          linkedSession={linkedSession}
          earlierSessions={otherAppointmentSessions.map((r) => ({ ...r, authorName: nameOf(r.practitionerId) }))}
        />
      )}

      {
}
      {!isCancelled && (
        <ConsultationNotesCard
          clientId={data.client?.id ?? null}
          isConsultation={data.service?.modality === "consultation"}
          summary={clinicalNotesSummary}
        />
      )}

      <TreatmentPlanCard
        plans={activePlans}
        clientId={data.client?.id ?? null}
      />

      {typedStatus === "confirmed" && (
        <section className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
          <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Outcome
          </h2>
          <p className="text-xs text-neutral-500">
            {displayStatus === "done"
              ? "This appointment's time has passed, so it shows as Done. Its status stays confirmed, so mark no-show if the client did not arrive."
              : "Mark no-show only if the client did not arrive (available after the end time)."}
          </p>
          <AppointmentLifecycleActions
            appointmentId={id}
            status={typedStatus}
            startsAt={data.starts_at}
            endsAt={data.ends_at}
            canComplete={canCompleteAppointment(practitioner, data.practitioner_id)}
          />
        </section>
      )}

      {
}
      {showHandover && handoverTeammates !== null && (
        <section data-testid="handover-section" className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
          <SectionLabel as="h2">Hand over</SectionLabel>
          <p className="text-xs text-neutral-500">
            Give this appointment to a teammate who is free at this time. The time stays the same, the owner is notified,
            and charts already written keep their author.
          </p>
          <HandoverForm
            appointmentId={id}
            currentPractitionerId={data.practitioner_id ?? null}
            teammates={handoverTeammates}
            requestKey={randomUUID()}
          />
        </section>
      )}

      {}
      {typedStatus === "completed" && (readyMark || canMarkReadyForCheckout(viewer, apptAssignment)) && (
        <section data-testid="ready-for-checkout-section" className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
          <SectionLabel as="h2">Checkout</SectionLabel>
          {readyMark ? (
            <p data-testid="ready-for-checkout-status" className="text-sm">
              <span className="font-medium">Ready for checkout</span>
              <span className="text-neutral-500">
                {" · "}marked by {nameOf(readyMark.markedByPractitionerId)} · <FormattedDateTime iso={readyMark.markedAt} />
              </span>
            </p>
          ) : (
            <>
              <p className="text-xs text-neutral-500">Let the owner know this visit is finished and ready to be checked out.</p>
              <ReadyForCheckoutButton appointmentId={id} />
            </>
          )}
        </section>
      )}

      {isOwner && handoverLog.length > 0 && (
        <section data-testid="handover-log" className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
          <SectionLabel as="h2">Handovers</SectionLabel>
          <ul className="flex flex-col gap-1 text-xs">
            {handoverLog.map((h) => (
              <li key={h.id} data-testid="handover-log-entry">
                {nameOf(h.actorPractitionerId)} handed over from {nameOf(h.previousPractitionerId)} to {nameOf(h.newPractitionerId)}
                {" · "}
                <FormattedDateTime iso={h.createdAt} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {
}
      {repairState && isTerminalOutcome && (
        <AppointmentOutcomeRepair
          appointmentId={id}
          status={typedStatus as RevertibleStatus}
          repairState={repairState}
        />
      )}

      {
}
      {isOwner && typedStatus === "completed" && (
        <section className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
          <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Payment
          </h2>
          <p className="text-xs text-neutral-500">
            Take payment for this appointment. Charting is separate. You can
            finish charting later.
          </p>
          <AppointmentCheckoutCell
            appointmentId={id}
            status={typedStatus}
            paymentState={checkoutPaymentState}
            billed={checkoutBilled}
          />
        </section>
      )}

      {
}
      {data.client && (
        <PostcareSection
          clientEmail={data.client?.email ?? null}
          appointmentStatus={typedStatus}
          appointmentId={id}
          studioName={studio.name}
          studioEmail={
            (studio.postcare_contact_email?.trim() || studio.owner_email) ??
            null
          }
          studioTimezone={studio.timezone}
          aftercareText={studio.postcare_aftercare_text}
          warningSignsText={studio.postcare_warning_signs_text}
          productRecommendationsText={
            studio.postcare_product_recommendations_text
          }
          reviewUrl={studio.postcare_review_url}
          reviewPromptText={studio.postcare_review_prompt_text}
          clientName={storedClientName}
          serviceName={data.service?.name ?? null}
          serviceModality={data.service?.modality ?? null}
          startsAt={data.starts_at}
          practitionerName={data.practitioner?.display_name ?? null}
          postcareEmailSentAt={data.postcare_email_sent_at}
          postcareEmailSendAttempts={data.postcare_email_send_attempts}
          postcareEmailClaimedAt={data.postcare_email_claimed_at}
          postcareEmailFailedAt={data.postcare_email_failed_at}
          isOwner={isOwner}
        />
      )}

      {typedStatus === "completed" && (
        <NextStepCard
          clientId={data.client?.id ?? null}
          appointmentId={id}
          linkedSession={linkedSession}
          isOwner={isOwner}
        />
      )}

      {typedStatus === "no_show" && (
        <section className="rounded-lg border border-neutral-200 bg-neutral-50 p-5 text-sm dark:border-neutral-800 dark:bg-neutral-900">
          No-show
        </section>
      )}

      {isCancelled ? (
        <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-neutral-50 p-5 text-sm dark:border-neutral-800 dark:bg-neutral-900">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">Cancelled</span>
            {data.cancelled_by && (
              <span className="text-neutral-600 dark:text-neutral-400">
                by {data.cancelled_by}
              </span>
            )}
            {data.cancelled_at && (
              <span className="text-neutral-600 dark:text-neutral-400">
                · <FormattedDateTime iso={data.cancelled_at} />
              </span>
            )}
            {
}
            {cancelledQuicklyMinutes !== null && (
              <span
                className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
                title="Cancelled within 15 minutes of booking"
              >
                {cancelledQuicklyMinutes === 0
                  ? "Cancelled within a minute of booking"
                  : `Cancelled ${cancelledQuicklyMinutes} minute${cancelledQuicklyMinutes === 1 ? "" : "s"} after booking`}
              </span>
            )}
            {
}
            {cancellationInsight?.follow_up_allowed === true && (
              <span className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Follow-up okay
              </span>
            )}
          </div>

          {
}
          {(cancellationInsight?.reason_label ||
            data.cancellation_reason) && (
            <div className="text-neutral-700 dark:text-neutral-300">
              <span className="font-medium">Cancellation reason: </span>
              {cancellationInsight?.reason_label ||
                data.cancellation_reason}
            </div>
          )}
          {cancellationInsight?.note && (
            <div className="text-neutral-700 dark:text-neutral-300">
              <span className="font-medium">Client note: </span>
              {cancellationInsight.note}
            </div>
          )}

          {
}
          {cancellationInsight?.follow_up_allowed === true && (
            <details className="mt-1 text-neutral-700 dark:text-neutral-300">
              <summary className={cx("cursor-pointer text-xs font-medium uppercase tracking-wider text-neutral-500", TEXT_LINK_FEEDBACK)}>
                Suggested follow-up message
              </summary>
              <p className="mt-2 whitespace-pre-line text-sm">
                No worries at all about the cancellation. If another
                time would work better or if anything was confusing
                during booking, feel free to let me know.
              </p>
            </details>
          )}
        </section>
      ) : isCancelable ? (
        <>
          <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
            <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
              Reschedule
            </h2>
            <p className="text-xs text-neutral-500">
              Move this appointment to a new time. Same appointment and details,
              only the time changes, and the client is notified.
            </p>
            <MoveAppointmentButton
              appointment={{
                id,
                startsAt: data.starts_at,
                endsAt: data.ends_at,
                durationMinutes: data.duration_minutes,
                clientName: data.client?.name ?? null,
                serviceName: data.service?.name ?? null,
                practitionerName: data.practitioner?.display_name ?? null,
              }}
              studioTimezone={studio.timezone}
              timeFormat={resolveTimeFormat(studio)}
            />
          </section>
          <PractitionerCancelForm appointmentId={id} />
        </>
      ) : null}

      {
}
      {showManualFeeCard && manualFeeLateCancel && manualFeeNoShow && (
        <ManualFeeChargeCard
          appointmentId={id}
          lateCancel={projectFeeEligibility(manualFeeLateCancel, new Date(), isOwner)}
          noShow={projectFeeEligibility(manualFeeNoShow, new Date(), isOwner)}
        />
      )}

      {
}
      <AppointmentNotesEditor appointmentId={id} notes={data.notes ?? null} />

      {
}
      {data.referral_source && (
        <section className="rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
          <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            How they heard about us
          </h2>
          <p className="mt-2 text-neutral-700 dark:text-neutral-300">
            {referralSourceLabel(data.referral_source) ??
              data.referral_source}
          </p>
        </section>
      )}

      <details className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
        <summary className="cursor-pointer select-none text-xs font-medium uppercase tracking-wider text-neutral-500">
          Email activity
        </summary>
        <div className="mt-3 flex flex-col gap-1.5">
          <EmailRow
            label="Confirmation"
            iso={data.confirmation_sent_at}
            attempts={data.confirmation_send_attempts}
          />
          {
}
          <EmailRow
            label="24-hour email"
            iso={data.reminder_24h_sent_at}
            attempts={data.reminder_24h_send_attempts}
          />
          <EmailRow
            label="2-hour email"
            iso={data.reminder_2h_sent_at}
            attempts={data.reminder_2h_send_attempts}
          />
          {data.no_show_email_sent_at && (
            <EmailRow
              label="No-show follow-up"
              iso={data.no_show_email_sent_at}
              attempts={data.no_show_email_send_attempts}
            />
          )}
        </div>
      </details>
    </div>
  );
}

function StatusHeader({
  serviceName,
  startsAt,
  durationMinutes,
  practitioner,
  displayStatus,
}: {
  serviceName: string;
  startsAt: string;
  durationMinutes: number;
  practitioner: Pick<Practitioner, "id" | "display_name" | "color"> | null;
  displayStatus: AppointmentDisplayStatus;
}) {
  return (
    <header className="flex flex-col gap-2">
      <StatusPill status={displayStatus} />
      <h1 className="text-3xl font-semibold tracking-tight">{serviceName}</h1>
      <p className="text-sm text-neutral-500">
        <FormattedDateTime iso={startsAt} /> · {durationMinutes} min
      </p>
      <PractitionerLine practitioner={practitioner} />
    </header>
  );
}

function StatusPill({ status }: { status: AppointmentDisplayStatus }) {
  const variant: Record<
    AppointmentDisplayStatus,
    { label: string; classes: string }
  > = {
    upcoming: {
      label: "Confirmed",
      classes:
        "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200",
    },
    done: {
      label: "Done",
      classes:
        "bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-200",
    },
    completed: {
      label: "Completed",
      classes:
        "bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
    },
    cancelled: {
      label: "Cancelled",
      classes:
        "bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
    },
    no_show: {
      label: "No-show",
      classes:
        "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
    },
  };
  const v = variant[status];
  return (
    <span
      className={`inline-flex w-fit items-center rounded-full px-2.5 py-0.5 text-xs font-medium uppercase tracking-wider ${v.classes}`}
    >
      {v.label}
    </span>
  );
}

function PractitionerLine({
  practitioner,
}: {
  practitioner: Pick<Practitioner, "id" | "display_name" | "color"> | null;
}) {
  const name = practitioner?.display_name?.trim();
  if (!practitioner || !name) {
    return (
      <p className="text-sm text-neutral-400 dark:text-neutral-500">
        Unassigned
      </p>
    );
  }
  const color = resolvePractitionerColor(practitioner.color);
  return (
    <p className="flex items-center gap-2 text-sm">
      <span
        aria-hidden
        className={`inline-block h-2.5 w-2.5 rounded-full ${color.bg}`}
      />
      <span className="font-medium text-neutral-800 dark:text-neutral-200">
        {name}
      </span>
    </p>
  );
}

function ClientBriefingCard({
  client,
  tags,
  intake,
  fitzpatrick,
  appointmentId,
}: {
  client: ClientBriefing | null;
  tags: ClientTag[];
  intake: ClientIntakeForm | null;
  fitzpatrick: string | null;
  appointmentId: string;
}) {
  if (!client) {
    return (
      <section className="rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
        <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Client
        </h2>
        <p className="mt-2 text-neutral-500">Client deleted.</p>
      </section>
    );
  }
  const contact = [client.email, client.phone].filter(Boolean).join(" · ");
  return (
    <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        Client
      </h2>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link
          href={`/clients/${client.id}`}
          className={cx("text-base font-medium", TEXT_LINK_FEEDBACK)}
        >
          {client.name}
        </Link>
        {client.pronouns && (
          <span className="text-sm text-neutral-500">{client.pronouns}</span>
        )}
      </div>
      {
}
      <nav
        aria-label="Client navigation"
        className="mt-3 flex flex-wrap gap-2 text-xs"
      >
        <Link
          href={`/clients/${client.id}`}
          className={buttonClasses({ variant: "secondary", size: "sm" })}
        >
          View profile
        </Link>
        <Link
          href={`/clients/${client.id}/edit`}
          className={buttonClasses({ variant: "secondary", size: "sm" })}
        >
          Edit client
        </Link>
        <Link
          href={`/clients/${client.id}?tab=health`}
          className={buttonClasses({ variant: "secondary", size: "sm" })}
        >
          Health &amp; Forms
        </Link>
        {
}
        <Link
          href={`/clients/${client.id}?tab=notes&create_plan=1&returnTo=${encodeURIComponent(
            `/calendar/${appointmentId}`,
          )}`}
          className={buttonClasses({ variant: "primary", size: "sm" })}
        >
          Create treatment plan
        </Link>
        <Link
          href={`/clients/${client.id}?tab=notes`}
          className={buttonClasses({ variant: "secondary", size: "sm" })}
        >
          View treatment plans
        </Link>
      </nav>
      {contact && (
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          {contact}
        </p>
      )}
      {tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {tags.map((t) => (
            <span
              key={t.id}
              className="inline-flex items-center rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
            >
              {t.label}
            </span>
          ))}
        </div>
      )}
      {(fitzpatrick || client.skin_notes) && (
        <div className="mt-3 flex flex-col gap-1 text-sm">
          {fitzpatrick && (
            <p className="text-neutral-700 dark:text-neutral-300">
              <span className="text-neutral-500">Fitzpatrick:</span>{" "}
              {fitzpatrick}
            </p>
          )}
          {
}
          {client.skin_notes && (
            <p className="whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">
              <span className="text-neutral-500">Legacy skin notes:</span>{" "}
              {client.skin_notes}
            </p>
          )}
        </div>
      )}
      <IntakeStatusLine intake={intake} clientId={client.id} />
    </section>
  );
}

function IntakeStatusLine({
  intake,
  clientId,
}: {
  intake: ClientIntakeForm | null;
  clientId: string;
}) {
  if (!intake) {
    return (
      <p className="mt-3 text-xs font-medium text-amber-700 dark:text-amber-400">
        Intake: no form on file.
      </p>
    );
  }
  if (intake.status === "reviewed") {
    return (
      <p className="mt-3 text-xs">
        <span className="text-neutral-500">Intake:</span>{" "}
        <span className="font-medium text-emerald-700 dark:text-emerald-400">
          Reviewed
        </span>{" "}
        ·{" "}
        <Link
          href={practitionerIntakeReviewHref(clientId)}
          className={cx("text-neutral-700 dark:text-neutral-300", TEXT_LINK_FEEDBACK)}
        >
          Review intake
        </Link>
      </p>
    );
  }
  if (intake.status === "submitted") {
    return (
      <p className="mt-3 text-xs">
        <span className="text-neutral-500">Intake:</span>{" "}
        <span className="font-medium text-amber-700 dark:text-amber-400">
          Awaiting review
        </span>{" "}
        ·{" "}
        <Link
          href={practitionerIntakeReviewHref(clientId)}
          className={cx("text-neutral-700 dark:text-neutral-300", TEXT_LINK_FEEDBACK)}
        >
          Review intake
        </Link>
      </p>
    );
  }
  if (intake.status === "in_progress") {
    return (
      <p className="mt-3 text-xs font-medium text-amber-700 dark:text-amber-400">
        Intake: started, not yet submitted.
      </p>
    );
  }
  return null;
}

function LastTreatmentSection({
  memory,
  unavailable,
  narrative,
  clientId,
}: {
  memory: AppointmentPrepMemory | null;
  unavailable: boolean;
  narrative: AppointmentPrepLoad["narrative"];
  clientId: string | null;
}) {
  const { external } = buildPrepProvenanceModel({
    selected: memory
      ? { sessionId: memory.sessionId, startedAt: memory.startedAt }
      : null,
    ownPlan: memory?.notes.forNextVisit?.text ?? null,
    ownLegacyNotes: memory?.notes.general[0]?.text ?? null,
    windowPlan: narrative.plan,
    windowLegacyNotes: narrative.legacySessionNotes,
  });
  if (unavailable && !memory) {
    return (
      <section
        data-testid="appointment-prep-unavailable"
        className="flex flex-col gap-3 rounded-lg border border-dashed border-amber-300 p-5 text-sm text-amber-900 dark:border-amber-800 dark:text-amber-200"
      >
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-amber-700 dark:text-amber-300">
            Last treatment
          </h2>
          <p className="mt-2">
            Previous treatment could not be loaded. Open the client&rsquo;s
            chart to review it before treating.
          </p>
        </div>
        <PriorNarrative items={external} />
      </section>
    );
  }
  if (!memory || !clientId) {
    return (
      <section
        data-testid="appointment-prep-empty"
        className="flex flex-col gap-3 rounded-lg border border-dashed border-neutral-300 p-5 text-sm text-neutral-500 dark:border-neutral-700"
      >
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Last treatment
          </h2>
          <p className="mt-2">No previous treatment charted for this client.</p>
        </div>
        {external.length > 0 && <PriorNarrative items={external} />}
      </section>
    );
  }
  return (
    <>
      <AppointmentPrepMemoryCard clientId={clientId} memory={memory} />
      {external.length > 0 && (
        <section
          data-testid="appointment-prep-external-narrative"
          className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800"
        >
          <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            From another visit
          </h2>
          <p className="mt-1 text-xs text-neutral-500">
            Recorded on a visit other than the treatment above.
          </p>
          <div className="mt-3">
            <PriorNarrative items={external} />
          </div>
        </section>
      )}
    </>
  );
}

function PriorNarrative({ items }: { items: PrepNarrativeRenderItem[] }) {
  if (items.length === 0) return null;
  return (
    <div data-testid="prep-prior-narrative" className="flex flex-col gap-3">
      {items.map((item) => (
        <div
          key={item.key}
          data-testid={
            item.source === "next_session_note"
              ? "prep-prior-plan"
              : "prep-prior-legacy-notes"
          }
          className={
            item.source === "next_session_note"
              ? "rounded-md border border-blue-200 bg-blue-50 px-4 py-3 dark:border-blue-900 dark:bg-blue-950/40"
              : ""
          }
        >
          <p
            className={
              item.source === "next_session_note"
                ? "text-[11px] font-semibold uppercase tracking-wider text-blue-800 dark:text-blue-300"
                : "text-[11px] font-medium uppercase tracking-wider text-neutral-500"
            }
          >
            {item.label}
          </p>
          {
}
          {
}
          <p
            data-testid="prep-prior-date"
            className={
              item.source === "next_session_note"
                ? "text-xs text-blue-800 dark:text-blue-300"
                : "text-xs text-neutral-500"
            }
          >
            <FormattedDateTime iso={item.startedAt} format="date" />
            {item.chronology === "after_selected_treatment"
              && ", after the treatment above"}
            {item.chronology === "before_selected_treatment"
              && ", before the treatment above"}
          </p>
          <p
            className={
              item.source === "next_session_note"
                ? "mt-0.5 whitespace-pre-wrap break-words text-sm text-blue-950 dark:text-blue-100"
                : "mt-0.5 whitespace-pre-wrap break-words text-sm text-neutral-700 dark:text-neutral-300"
            }
          >
            {item.text}
          </p>
        </div>
      ))}
    </div>
  );
}

function ChartSessionCard({
  appointmentId,
  clientId,
  linkedSession,
  earlierSessions = [],
}: {
  appointmentId: string;
  clientId: string | null;
  linkedSession: Pick<Session, "id" | "started_at" | "modality"> | null;
  earlierSessions?: Array<Pick<Session, "id" | "started_at" | "modality"> & { authorName: string }>;
}) {
  if (!clientId) {
    return null;
  }
  const earlier =
    earlierSessions.length > 0 ? (
      <ul className="mt-2 flex flex-col gap-1 text-xs text-neutral-500" data-testid="earlier-sessions">
        {earlierSessions.map((e) => (
          <li key={e.id}>
            Earlier chart by {e.authorName}:{" "}
            <Link href={`/clients/${clientId}/sessions/${e.id}`} className={TEXT_LINK_FEEDBACK} data-testid="earlier-session-link">
              <FormattedDateTime iso={e.started_at} />
            </Link>
            {" · "}
            {e.modality}
          </li>
        ))}
      </ul>
    ) : null;
  if (linkedSession) {
    return (
      <section className="rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
        <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Session for this appointment
        </h2>
        <p className="mt-2">
          <Link
            href={`/clients/${clientId}/sessions/${linkedSession.id}`}
            className={cx("font-medium", TEXT_LINK_FEEDBACK)}
            data-testid="appointment-chart-session-link"
          >
            <FormattedDateTime iso={linkedSession.started_at} />
          </Link>
          <span className="text-neutral-500"> · {linkedSession.modality}</span>
        </p>
        {earlier}
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-dashed border-neutral-300 p-5 text-sm dark:border-neutral-700">
      <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        Session for this appointment
      </h2>
      <p className="text-neutral-500">
        Not charted yet. Logging from here links the session to this
        appointment.
      </p>
      <Link
        href={`/clients/${clientId}/sessions/new?appointment_id=${encodeURIComponent(appointmentId)}`}
        className={buttonClasses({ variant: "primary", size: "sm", className: "self-start" })}
        data-testid="appointment-chart-new-session"
      >
        + Chart session
      </Link>
      {earlier}
    </section>
  );
}

function NextStepCard({
  clientId,
  appointmentId,
  linkedSession,
  isOwner,
}: {
  clientId: string | null;
  appointmentId: string;
  linkedSession: Pick<Session, "id" | "started_at" | "modality"> | null;
  isOwner: boolean;
}) {
  if (!clientId) {
    return (
      <section className="rounded-lg border border-neutral-200 bg-neutral-50 p-5 text-sm dark:border-neutral-800 dark:bg-neutral-900">
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Appointment completed
        </p>
      </section>
    );
  }

  const sessionStarted = linkedSession?.started_at != null;
  const sessionId = linkedSession?.id ?? null;

  let ctaHref: string;
  let ctaLabel: string;
  if (!linkedSession) {
    ctaHref = `/clients/${clientId}/sessions/new?appointment_id=${encodeURIComponent(appointmentId)}`;
    ctaLabel = "Start session";
  } else if (!sessionStarted || !isOwner) {
    ctaHref = `/clients/${clientId}/sessions/${sessionId}`;
    ctaLabel = "Open session";
  } else {
    ctaHref = `/clients/${clientId}/sessions/${sessionId}#session-payment`;
    ctaLabel = "Go to billing";
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-neutral-50 p-5 text-sm dark:border-neutral-800 dark:bg-neutral-900">
      <div>
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Appointment completed
        </p>
        <p className="mt-1 text-sm text-neutral-700 dark:text-neutral-300">
          {isOwner
            ? "Next step: chart the session, then charge a saved card or record how the visit was settled."
            : "Next step: chart the session. The studio owner takes payment."}
        </p>
      </div>
      <Link
        href={ctaHref}
        className={buttonClasses({ variant: "primary", size: "sm", className: "self-start" })}
      >
        {ctaLabel}
      </Link>
      {linkedSession && (
        <p className="text-xs text-neutral-500">
          Linked session: {linkedSession.modality}
          {linkedSession.started_at && (
            <>
              {" · started "}
              <FormattedDateTime iso={linkedSession.started_at} />
            </>
          )}
        </p>
      )}
    </section>
  );
}

function TreatmentPlanCard({
  plans,
  clientId,
}: {
  plans: ReadonlyArray<TreatmentPlan & { attached_count: number }>;
  clientId: string | null;
}) {
  if (plans.length === 0) {
    return (
      <section className="rounded-lg border border-dashed border-neutral-300 p-5 text-sm text-neutral-500 dark:border-neutral-700">
        <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Treatment plan
        </h2>
        <p className="mt-2">No active treatment plan yet.</p>
        {clientId && (
          <p className="mt-2 text-xs">
            <Link
              href={`/clients/${clientId}?tab=notes`}
              className={cx("text-neutral-700 dark:text-neutral-300", TEXT_LINK_FEEDBACK)}
            >
              Open treatment plans
            </Link>
          </p>
        )}
      </section>
    );
  }
  return (
    <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        Treatment plan
      </h2>
      <ul className="mt-2 flex flex-col gap-2 text-sm">
        {plans.map((p) => (
          <li
            key={p.id}
            className="flex flex-wrap items-baseline justify-between gap-3"
          >
            {clientId ? (
              <Link
                href={`/clients/${clientId}?tab=notes`}
                className={cx("font-medium", TEXT_LINK_FEEDBACK)}
              >
                {p.name}
              </Link>
            ) : (
              <span className="font-medium">{p.name}</span>
            )}
            <span className="text-xs text-neutral-500">
              {p.attached_count}{" "}
              {p.attached_count === 1 ? "session" : "sessions"}
              {p.suggested_visit_count > 0 && ` of ~${p.suggested_visit_count}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function EmailRow({
  label,
  iso,
  attempts,
}: {
  label: string;
  iso: string | null;
  attempts: number;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
      <span className="text-neutral-500">{label}</span>
      {iso ? (
        <span className="text-neutral-700 dark:text-neutral-300">
          Sent <FormattedDateTime iso={iso} />
        </span>
      ) : attempts > 0 ? (
        <span className="text-amber-700 dark:text-amber-400">
          Failed after {attempts} attempt{attempts === 1 ? "" : "s"}
        </span>
      ) : (
        <span className="text-neutral-400">Not sent</span>
      )}
    </div>
  );
}
