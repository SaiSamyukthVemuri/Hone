import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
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
// APPOINTMENT BOUNDARY B4 (migration 0173). The governed repair surfaces that
// replace the operational hatch 0172 closed: owner-only outcome correction and
// the member-authorized appointment-notes correction.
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
  // Safe, internal-only back link: returns to the view/date the practitioner
  // came from (falls back to /calendar). Never an external URL.
  const backHref = calendarReturnHref(await searchParams);
  const justCancelled = (await searchParams).cancelled === "1";
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const isOwner = practitioner.role === "owner";
  const supabase = await createClient();

  // HON-58: the page shows the DISPLAY name (preferred, else stored), computed here on the server. The embed names
  // its columns (never `*`, never the legal identity table); `preferred_name` is read with the shared missing-column fallback.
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
  if (!data) notFound();
  // Client communications keep the STORED name until the studio decides whether they use the preferred name: the send action
  // greets with the stored name, so every preview on this page must too. Captured before the display name replaces it.
  const storedClientName = data.client?.name ?? "";
  // ONE string leaves this block for the screen: the preferred and stored names are not both passed on to the rest of the page.
  if (data.client) {
    const { preferred_name: preferredName, ...rest } = data.client as typeof data.client & { preferred_name?: string | null };
    data.client = { ...rest, name: clientDisplayName({ name: rest.name, preferred_name: preferredName }) };
  }

  // HON-109 (Open appointment): the client-scoped reads start HERE, as soon as the appointment join has returned and passed notFound() and its studio
  // scope above, and before the owner-only payment and repair reads below are awaited. They used to wait behind those reads although they need only
  // this row's client id and start time. Nothing about WHAT is read, WHO may read it or how a failure surfaces changed: the promise is awaited, and
  // rethrows, exactly where the wave used to run. The no-op catch only stops a rejection from being reported as unhandled if a payment read throws first.
  const clientWave = data.client
    ? (() => {
        const clientId = data.client.id;
        const wave = Promise.all([
          getPinnedNotesForClient(studio.id, clientId),
          getClientTags(studio.id, clientId),
          getLatestIntakeForClient(studio.id, clientId),
          getTreatmentPlansForClient(studio.id, clientId),
          // THE newest charted treatment before this appointment. Same selector,
          // same batched block read and same fail-soft contract as the charting
          // screen and /sessions/new, this page just has to fetch its own bounded
          // candidate window, because it is appointment-scoped and (deliberately)
          // never loads the client profile.
          //
          // Two round-trips, independent of how long the client's history is, how
          // many areas each block treats and how many passes each area carries. It
          // replaces three: newest row → that row's blocks → structured areas.
          loadLastChartedTreatmentForClient({
            studioId: studio.id,
            clientId,
            // Strictly before this appointment. Not now(), which would let a
            // session charted after the appointment began win; not omitted, which
            // would let a future booking's session win.
            before: data.starts_at,
            // This appointment's own visit record is never its own history.
            excludeAppointmentId: id,
          }),
          // PR #156 (migration 0068). Explicitly linked session, if one
          // was logged against this appointment id. ON DELETE SET NULL
          // means the row is queryable even if the parent appointment
          // is later removed; we still filter to the current appointment
          // id so a freshly-nulled row does not surface here. The query
          // returns the most recent linked session in case future flows
          // ever produce more than one (today the action treats the FK
          // as effectively one-to-one per coalesce window).
          supabase
            .from("sessions")
            // HON-48: every live session on this appointment with its author, so the Chart link can follow the
            // CURRENT assignee (pickChartSession) and an earlier author's session is listed, not reopened.
            .select("id, started_at, modality, practitioner_id")
            .eq("studio_id", studio.id)
            .eq("client_id", clientId)
            .eq("appointment_id", id)
            .is("deleted_at", null)
            .order("started_at", { ascending: false })
            .limit(20),
          // Latest consultation + skin/hair note. It depends on NOTHING else in
          // this block (only `clientId`, which is already in hand) so it belongs
          // INSIDE this parallel wave. Awaiting it after the wave added a whole
          // extra round-trip to every appointment render, including the
          // electrolysis and laser visits where the card goes on to render
          // nothing. Same helper the client profile calls: no new query shape, no
          // second note model, no write path.
          getClinicalNotesSummary(clientId),
        ]);
        wave.catch(() => undefined);
        return wave;
      })()
    : null;

  const isCancelled = data.status === "cancelled";

  // PR #144. When the appointment is cancelled, load the latest
  // `cancelled` audit row so we can surface the structured insight
  // the public token path now captures (reason machine value, label
  // snapshot, optional note, follow-up permission). Studio members
  // can read appointment_audit via RLS (migration 0010); no service
  // role needed. The shape is jsonb so we narrow at use sites.
  // Practitioner-initiated cancellations produce a different details
  // shape (no reason_label / note / follow_up_allowed) and the UI
  // below falls through to the existing column-based rendering for
  // those rows.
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

  // Compute "cancelled quickly" from the row's own timestamps. The
  // window is 15 minutes between created_at and cancelled_at; if the
  // row was created and cancelled within that window the practitioner
  // sees a small "Cancelled quickly" hint with the elapsed minutes.
  // No new column, no migration; just arithmetic on what the row
  // already stores. Returns null when the appointment is not
  // cancelled or when either timestamp is missing or malformed.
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

  // PR #145. Manual cancellation/no-show fee preview. Both eligibility
  // snapshots are computed when the appointment is cancelled or
  // no_show; the card UI toggles between them locally without a
  // round-trip. The helper itself is read-only and runs through
  // service-role; no Stripe call, no row write. The future Stripe-
  // charge PR will reuse the same helper before any PaymentIntent.
  // HON-44 (Sam decision 12): card charges are owner-only, so the fee card and its
  // two eligibility reads exist for the owner alone.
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

  // P0-1 + P0-3: typed alias so the lifecycle component sees an exhaustive
  // status union and not the raw `string` from the database row type.
  const typedStatus = data.status as
    | "confirmed"
    | "completed"
    | "cancelled"
    | "no_show";

  // Quick checkout: the appointment's coarse payment state, so the Payment
  // section shows Paid/Processing/Refunded or the Checkout entry: the SAME
  // bounded loader + cell the dashboard uses (one flow, not two).
  // Owner-only (HON-44): a non-owner never queries payment state and sees no
  // payment section.
  const checkoutStates =
    isOwner && typedStatus === "completed"
      ? await getAppointmentPaymentStates(studio.id, [id], studio.timezone, isOwner)
      : null;
  // A missing entry means the loader could not speak for this appointment; that is not the same as "no session".
  const checkoutPaymentState = checkoutStates ? (checkoutStates.get(id) ?? "unavailable") : "no_session";
  const checkoutBilled = checkoutStates ? isBilledVisit(checkoutStates, id) : false;

  // Workflow fix 3 (preserved): cancel surface only for confirmed +
  // future. Past/in-progress confirmed appointments expose Mark
  // complete / Mark no-show only.
  const startsAtMs = new Date(data.starts_at).getTime();
  const isCancelable =
    typedStatus === "confirmed"
    && Number.isFinite(startsAtMs)
    && startsAtMs > Date.now();

  // Display-derived status (DB row unchanged). A past confirmed appointment
  // reads as "Done"; the stored status stays confirmed so Mark no-show stays
  // available. Computed at render time; no timer.
  const displayStatus = appointmentDisplayStatus(data.status, data.ends_at);

  // APPOINTMENT BOUNDARY B4. Outcome repair eligibility, resolved SERVER-SIDE
  // so the surface can explain a block instead of rendering a control that the
  // command would inevitably refuse. Loaded ONLY for an owner looking at a
  // terminal appointment: a member never sees the surface and never pays for
  // the lookup. `revert_appointment_outcome` re-derives the owner check in SQL
  // regardless of what is rendered here.
  const isTerminalOutcome =
    typedStatus === "completed"
    || typedStatus === "no_show"
    || typedStatus === "cancelled";
  // The loader takes ONLY the appointment id: it re-reads the appointment
  // scoped by (id, studio_id) and derives the status from the database itself,
  // so neither this page nor a direct caller can steer it with a status the row
  // does not have.
  const repairState: AppointmentRepairState | null =
    isOwner && isTerminalOutcome
      ? await loadAppointmentRepairStateAction(id)
      : null;

  // Briefing reads: every additional fetch below is read-only,
  // scoped to the authenticated practitioner's studio via RLS, and
  // already used elsewhere in the app. No new RPCs, no mutations.
  let pinnedNotes: Awaited<ReturnType<typeof getPinnedNotesForClient>> = [];
  let tags: ClientTag[] = [];
  let intake: ClientIntakeForm | null = null;
  let treatmentPlans: Awaited<
    ReturnType<typeof getTreatmentPlansForClient>
  > = [];
  // Appointment preparation uses the same newest-charted-treatment authority as
  // the active charting and new-session surfaces
  // (lib/sessions/charted-session.ts, reached through
  // loadLastChartedTreatmentForClient). There is ONE definition of "the last
  // treatment" in the product and this page no longer carries a second one.
  //
  // What it replaces: a `sessions … order started_at desc limit 1` read whose
  // chosen row was then inspected for blocks. That query has no way to ask
  // whether a session CONTAINS anything, so an abandoned empty session, one is
  // created the instant a practitioner taps a modality on /sessions/new, or a
  // newer administrative row, or a void row, or this appointment's own
  // in-progress session, permanently won the lookup and rendered an empty "Last
  // session" over the real treatment sitting one row below.
  let prepMemory: AppointmentPrepMemory | null = null;
  // True only when a read itself failed, never for a first-visit client, and
  // never merely because nothing is charted.
  let prepUnavailable = false;
  // Practitioner narrative recovered from the candidate window. Survives BOTH
  // "nothing charted" and "the block read failed", because a plan can be
  // written on a visit that never got charted and because those rows were
  // already fetched successfully. Rendered only when no treatment card owns it.
  let prepNarrative: AppointmentPrepLoad["narrative"] = {
    plan: null,
    legacySessionNotes: null,
  };
  // PR #156 (migration 0068). The session, if any, that was logged
  // explicitly against THIS appointment via the new appointment_id
  // FK. Distinct from `prepMemory` above, which is the newest charted
  // treatment BEFORE this appointment. The linked session is the
  // per-visit treatment record for this appointment; when present, the
  // appointment is already charted and the Chart session affordance
  // becomes a View session link instead. The two can never be the same
  // row: the prep loader excludes every session carrying this
  // appointment id.
  let linkedSession: Pick<Session, "id" | "started_at" | "modality"> | null =
    null;
  // HON-48: other authors' sessions on this appointment (e.g. charted before a handover). Listed read-only.
  let otherAppointmentSessions: Array<Pick<Session, "id" | "started_at" | "modality"> & { practitionerId: string | null }> = [];
  // Latest consultation + skin/hair note for this client. Reuses the SAME
  // helper the client profile already calls, no new query shape, no second
  // note model, and no write path. Only the head of each kind is read; the
  // full dated history stays on the Consultation tab.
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

    // The complete pre-visit view model: every treated area with laterality,
    // the complete per-area setup, the outcomes kept separate from that setup,
    // and the WHOLE practitioner narrative: at full length, with line breaks
    // preserved and nothing clamped. Assembled by a pure builder; this page
    // decides nothing about which notes exist or how they group.
    //
    // Structured areas arrive inside the same block select the loader already
    // performs, so the old attachStructuredAreas round-trip is gone.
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

  // HON-48 (0415): handover, Ready for checkout and the owner's handover log. Every read fails soft.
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

      {/* PR #156 (migration 0068). Chart-this-appointment affordance.
          Skipped on cancelled appointments (nothing to chart) but
          shown for confirmed / done / completed / no_show so the
          practitioner can record what happened or look at what they
          already charted. When a linked session exists, the card
          becomes a "View session" link. When no linked session
          exists, it forwards to /clients/[id]/sessions/new with
          ?appointment_id so the action stamps the FK. This is the
          single appointment-context write-forward surface in this PR;
          there is intentionally no appointment picker on the
          client-scoped flow. */}
      {/* PR #181. ChartSessionCard is hidden for completed appointments
          because the NextStepCard (rendered further down) is the
          primary CTA surface for that state and shows the same
          linked-session info in a billing-aware form. Cancelled
          appointments hide ChartSessionCard as before; no_show /
          confirmed still see it. */}
      {!isCancelled && typedStatus !== "completed" && (
        <ChartSessionCard
          appointmentId={id}
          clientId={data.client?.id ?? null}
          linkedSession={linkedSession}
          earlierSessions={otherAppointmentSessions.map((r) => ({ ...r, authorName: nameOf(r.practitionerId) }))}
        />
      )}

      {/* Consultation + skin/hair notes. Rendered AFTER ChartSessionCard on
          purpose: a consultation may still include a short electrolysis test
          treatment (the same product fact the postcare section below encodes),
          so charting must remain reachable rather than being replaced by the
          notes CTA. Read-only; the write path is unchanged. */}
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

      {/* HON-48: hand the visit over to a teammate (assignee or owner). The command enforces eligibility,
          availability and conflicts, logs the change and notifies the owner. Earlier charts keep their author. */}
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

      {/* HON-48: Ready for checkout. Payment stays owner-only; the practitioner only says the visit is ready. */}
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

      {/* APPOINTMENT BOUNDARY B4 (0173). The reverse edge. Shown only to an
          owner, only for a terminal outcome, and only where the repair is
          actually reachable, when it is blocked the component explains why
          rather than offering a control that would fail. This is the surface
          that makes AppointmentLifecycleActions' "cannot be undone from this
          screen" no longer the end of the story. */}
      {repairState && isTerminalOutcome && (
        <AppointmentOutcomeRepair
          appointmentId={id}
          status={typedStatus as RevertibleStatus}
          repairState={repairState}
        />
      )}

      {/* Quick checkout (Chloe): take payment for a completed appointment right
          here, without navigating into charting. The modal reuses the existing
          session-payment card + actions; charting is independent. */}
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

      {/* Postcare email. Manual, practitioner-driven, NOT a completion
          event. The previous version hard-hid this section for
          consultations; per Chloe's clarification (consultations
          sometimes include a short electrolysis test treatment), the
          section now renders for consultations too, gated by an
          explicit "treatment was performed" confirmation on send.
          B8 / 0177: status IS now a gate: postcare is completed-only,
          enforced by claim_postcare_send and reflected here so the surface
          does not offer a send the command would refuse. Empty postcare
          aftercare text is
          surfaced as inline guidance, not a silent block. The section
          renders a clear "Postcare unavailable: no client email"
          state instead of vanishing when the client has no EMAIL. (A deleted
          client row is a different case and still renders nothing.) */}
      {data.client && (
        <PostcareSection
          clientEmail={data.client?.email ?? null}
          appointmentStatus={typedStatus}
          appointmentId={id}
          studioName={studio.name}
          // Match the priority used by sendPostcareToClient
          // (postcareContactEmail helper): postcare_contact_email
          // overrides owner_email; the template omits the line when
          // both are blank.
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
            {/* PR #144. "Cancelled quickly" hint: rendered only when
                the cancellation happened within 15 minutes of the
                booking row being created. Shown to the practitioner
                only; never to the client. Computed above from the
                row's own timestamps so no schema change was needed. */}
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
            {/* PR #144. Follow-up permission. Surfaced as a small
                positive badge only when the client opted in.
                Absence is silent (no "no follow-up" badge in the
                main UI). */}
            {cancellationInsight?.follow_up_allowed === true && (
              <span className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Follow-up okay
              </span>
            )}
          </div>

          {/* PR #144. Reason label snapshot + note. Both are
              optional; we only render the labelled rows when the
              client supplied them. The label snapshot lives in the
              audit row (cancellationInsight.reason_label), and
              appointments.cancellation_reason carries the same
              string for back-compat with older surfaces. Prefer the
              snapshot when present. */}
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

          {/* PR #144. Suggested follow-up copy. Shown only when the
              client opted into follow-up. The practitioner can copy
              this into an email manually; we do not auto-send
              anything. */}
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
        // Workflow fix 3 (preserved): Cancel surface is shown ONLY when
        // the appointment is `confirmed` AND `starts_at > now()`. For
        // started/past confirmed appointments the lifecycle outcome
        // section above (Mark complete / Mark no-show) is the only
        // legitimate path.
        //
        // Move appointment shares that exact gate (confirmed + future). It is
        // the ONE shared responsive workflow: the same MoveAppointmentButton /
        // dialog / server actions used by the desktop preview drawer. A move
        // UPDATES this same appointment row (same id, same client/service/
        // payment/clinical links); it never cancels + rebooks.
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

      {/* PR #145. Manual cancellation/no-show fee preview. Rendered
          only when the appointment is cancelled or no_show. Both
          eligibility branches are pre-loaded server-side so the
          card's local type toggle is instant; the prepare action
          re-validates eligibility before any DB write. No Stripe
          call lives in this card. */}
      {showManualFeeCard && manualFeeLateCancel && manualFeeNoShow && (
        <ManualFeeChargeCard
          appointmentId={id}
          lateCancel={projectFeeEligibility(manualFeeLateCancel, new Date(), isOwner)}
          noShow={projectFeeEligibility(manualFeeNoShow, new Date(), isOwner)}
        />
      )}

      {/* APPOINTMENT BOUNDARY B4 (0173). Previously a read-only block that was
          hidden entirely when empty. Appointment notes were written once at
          booking time and, after 0172 revoked authenticated UPDATE on
          `appointments`, could not be corrected at all. Now any active member
          can fix them through the governed command. The section renders even
          when empty so the "Add notes" affordance exists; the clinical /
          client-safe hierarchy elsewhere on this page is unchanged. This is
          the OPERATIONAL booking note, not a clinical record. */}
      <AppointmentNotesEditor appointmentId={id} notes={data.notes ?? null} />

      {/* PR #163 (migration 0069). Practitioner-facing attribution
          row. The "How did you hear about us?" answer the client
          picked at booking time. Hidden when null so a brand-new
          client without an answer does not show an empty box. The
          label resolver lives in lib/booking/referral-source.ts so
          every surface reads the same display string. This is
          intentionally practitioner-only; it is NOT rendered in
          the client confirmation email, the portal, or the public
          booking confirmation page. */}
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
          {/* "email", not "reminder". Since 0186 these columns are the
              per-window EMAIL slot: when a studio has the appointment
              reminder off but intake reminders on, the email that consumed
              this slot was a standalone intake reminder. Labelling the row
              "24-hour reminder" would then claim a reminder was sent that
              was not - the same overclaim class as the pre-0100 postcare
              "Sent" badge. */}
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

// ---------------------------------------------------------------------------
// Status header: pulls the status pill out of the body copy so it's the
// first thing a practitioner reads.
// ---------------------------------------------------------------------------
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
    // Display-derived: a past confirmed appointment. Distinct from DB
    // "Completed" (neutral) so the two never read as the same thing.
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

// ---------------------------------------------------------------------------
// Client briefing: name + contact + pronouns + tags + skin + intake status
// in one calm card.
// ---------------------------------------------------------------------------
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
      {/* Quick navigation row to the parts of the client record the
          practitioner asked to be reachable directly from the
          appointment view ("workable links"). Only links to routes
          that exist today; no invented routes. Treatment plans
          land on the Treatment Plans tab where the inline editor
          lives; there is no standalone /clients/[id]/treatment-plans
          route, so a separate "Create" / "Edit" link is intentionally
          NOT added in this PR (would point to a non-existent route).
          Targets are min-h-[44px] friendly for mobile tap. */}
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
        {/* Primary CTA: open the client's Treatment Plans tab AND auto-open the
            existing create form (create_plan=1), with a validated back link to
            THIS appointment. Uses the appointment's own authorized client id;
            nothing is created until the practitioner presses Save. */}
        <Link
          href={`/clients/${client.id}?tab=treatment&create_plan=1&returnTo=${encodeURIComponent(
            `/calendar/${appointmentId}`,
          )}`}
          className={buttonClasses({ variant: "primary", size: "sm" })}
        >
          Create treatment plan
        </Link>
        <Link
          href={`/clients/${client.id}?tab=treatment`}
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
          {/* LEGACY label (Chloe Session 1A). This is the retired, in-place
              overwriteable clients.skin_notes column, not the append-only
              skin/hair-analysis clinical record. Labelling it prevents this
              appointment-prep surface from presenting unattributed historical
              profile text as the authoritative current analysis. */}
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
  // Intake color convention (see app/(app)/dashboard/page.tsx):
  //   reviewed → green/calm (good state)
  //   everything else (no form, in progress, awaiting review) → amber,
  //   because each is a "needs attention before this appointment" state
  //   Chloe said was too easy to miss when rendered as quiet grey.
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

// ---------------------------------------------------------------------------
// Appointment preparation memory. PR #190 turned this from a date+modality
// pointer into a compact per-area summary; Session 1D turns it into the COMPLETE
// pre-visit read: every treated area, the complete setup, the outcomes kept
// distinct from that setup, and the whole practitioner narrative at full length.
//
// Appointment preparation uses the same newest-charted-treatment authority as
// the active charting and new-session surfaces. This function is presentation
// only: it chooses between "there is a prior charted treatment" and "there is
// not", and delegates everything else to the shared card.
// ---------------------------------------------------------------------------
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
  // WHO OWNS WHAT is decided by one pure helper, not by the shape of this JSX.
  //
  // A treatment card owns the plan and its OWN visit's legacy notes. Legacy
  // notes belonging to a DIFFERENT, newer visit are NOT owned by it and must
  // still be shown: before Session 1D the page rendered the newest eligible
  // row's session_notes unconditionally, and this surface is the only render of
  // that column left in the product.
  // ONE authority decides ownership AND chronology; this component only lays
  // out the answer. `owned` is already rendered by the treatment card, so only
  // `external` is painted here, always attributed, never implied to belong to
  // the treatment above.
  const { external } = buildPrepProvenanceModel({
    selected: memory
      ? { sessionId: memory.sessionId, startedAt: memory.startedAt }
      : null,
    ownPlan: memory?.notes.forNextVisit?.text ?? null,
    ownLegacyNotes: memory?.notes.general[0]?.text ?? null,
    windowPlan: narrative.plan,
    windowLegacyNotes: narrative.legacySessionNotes,
  });
  // Null covers three genuinely different situations, and all three are
  // truthfully described by the same sentence: a first-visit client, a client
  // whose only other sessions carry no charting at all, and a failed read (the
  // loader fails soft: a memory panel must never take the appointment page
  // down). It is deliberately NOT an empty card with headings over nothing.
  // A FAILED read is not the same clinical statement as "no history". Saying
  // "no previous treatment" because a query timed out would have the
  // practitioner prep a forty-visit client as a first visit.
  if (unavailable && !memory) {
    // A FAILED read is not the same clinical statement as "no history". Any
    // narrative that WAS loaded is still shown: the candidate rows succeeded, so
    // discarding a safety instruction we already hold would compound the
    // failure rather than report it.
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
    // No charted treatment. That statement stays: a note-only visit is NOT a
    // treatment and must never be promoted to one, but the practitioner
    // narrative attached to those visits is still shown, because "nothing was
    // charted" and "there is nothing to know" are different things.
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
  // THE CARD PLUS anything it does not own. A newer uncharted visit's legacy
  // notes sit BELOW the treatment, dated, so they are never read as part of it.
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

// Practitioner narrative from prior visits that produced no charted treatment
// (or whose treatment detail could not be loaded). READ-ONLY, and deliberately
// never labelled as a treatment: it reuses the same section vocabulary the
// treatment card uses ("For next visit", "Legacy session notes") so the two
// surfaces read identically without either claiming the other's meaning.
//
// Full text, whole: whitespace-pre-wrap keeps the practitioner's line breaks
// and break-words keeps a long unbroken run from scrolling the page sideways.
// Practitioner narrative this screen must show but the treatment card does not
// own: the plan when there is no card, and legacy session_notes from a visit
// other than the one displayed. READ-ONLY. Every item is DATED, so a note from
// a later uncharted visit is never read as part of the treatment above it.
//
// Full text, whole: whitespace-pre-wrap keeps the practitioner's line breaks,
// break-words keeps a long unbroken run from scrolling the page sideways.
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
          {/* PROVENANCE. Every fallback item is dated, because it may come from
              a different visit than anything shown above it. A session id is
              never rendered: the date is the practitioner-meaningful handle. */}
          {/* PROVENANCE, in BOTH directions. Rendering a date only for the
              "after" case left an OLDER plan silently undated, and that silence
              read as "written at the treatment above", inverting the status of
              an instruction that may already have been carried out. Chronology
              is the ONLY relationship the data supports: a claim about whether
              an instruction still stands would be an inference Hone cannot
              make. See buildPrepProvenanceModel. */}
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

// ---------------------------------------------------------------------------
// PR #156 (migration 0068). Chart-this-appointment affordance. Two states:
//   * a session is already linked to this appointment id  → View session
//   * no linked session                                    → + Chart session
// Both states route to existing pages: the View link points at the
// session detail page where the practitioner edits entries / notes /
// blocks; the Chart link points at the new-session page with
// ?appointment_id, which the action validates against (studio_id,
// client_id) before stamping the FK. The card stays hidden on a
// cancelled appointment (LastSessionCard above already conveys what
// the practitioner needs in that case). No appointment status
// mutation happens here.
// ---------------------------------------------------------------------------
function ChartSessionCard({
  appointmentId,
  clientId,
  linkedSession,
  earlierSessions = [],
}: {
  appointmentId: string;
  clientId: string | null;
  linkedSession: Pick<Session, "id" | "started_at" | "modality"> | null;
  // HON-48: sessions another practitioner authored on this appointment (before a handover). Shown as their
  // own chart, read-only to anyone else; the Chart action never reopens them.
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

// ---------------------------------------------------------------------------
// PR #181. NextStepCard. Replaces the bare "Completed" placeholder
// section that previously rendered for typedStatus === 'completed'.
// The card makes the next practitioner action obvious so the
// appointment-to-billing handoff Chloe found weak after PR #180
// becomes a guided one-click path.
//
// Three sub-states, each with a single primary CTA:
//   1. No linked session exists yet           -> "Start session"
//        forwards to /clients/<id>/sessions/new?appointment_id=<id>
//        which is the same destination ChartSessionCard used; the
//        session-start action stamps the appointment_id FK and (per
//        PR #180) auto-marks the appointment completed. Because the
//       appointment is ALREADY completed here, the auto-mark is a
//       no-op; the link path stays unchanged so a future regression
//       is structurally caught.
//   2. Linked session exists, not started      -> "Open session"
//        (this case is rare today because sessions.started_at NOT
//       NULL DEFAULT now() means every inserted row has it; the
//       branch exists for defensive structural reasons.)
//   3. Linked session exists, started_at set   -> "Go to billing"
//       deep-links to the session page with #session-payment so
//       the practitioner lands on the payment card.
//
// No payment-eligibility logic lives here. The session page's
// SessionPaymentPrepareCard remains the single owner of "is billing
// ready", "card on file", "card authorization", and all per-status
// rendering. NextStepCard's only job is to make the next click
// obvious from the calendar surface.
// ---------------------------------------------------------------------------
function NextStepCard({
  clientId,
  appointmentId,
  linkedSession,
  isOwner,
}: {
  clientId: string | null;
  appointmentId: string;
  linkedSession: Pick<Session, "id" | "started_at" | "modality"> | null;
  // HON-44: billing is owner-only, so a non-owner is never sent to the (withdrawn)
  // payment card and is not told to charge.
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

// ---------------------------------------------------------------------------
// Treatment plan: active plans only on the briefing surface. Closed plans
// stay on the client profile.
// ---------------------------------------------------------------------------
function TreatmentPlanCard({
  plans,
  clientId,
}: {
  plans: ReadonlyArray<TreatmentPlan & { attached_count: number }>;
  // When set, plan names link to the Treatment Plans tab where the
  // inline editor lives. There is no standalone per-plan edit route
  // today; linking to the tab is the closest existing target.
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
              href={`/clients/${clientId}?tab=treatment`}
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
                href={`/clients/${clientId}?tab=treatment`}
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

// Three-state row:
//   * sent_at set         → "Sent <time>"
//   * sent_at null, attempts > 0 → "Failed after N attempt(s)"
//   * sent_at null, attempts = 0 → "Not sent"
// Pure read-only from the appointment row. Attempt counts come from the
// existing reminder_*_send_attempts / confirmation_send_attempts /
// no_show_email_send_attempts columns the row already loaded. No retry
// implied. This is just an honest status display.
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


// Postcare section (manual practitioner-triggered email).
//
// Server-renders the preview text once via buildPostcareEmail and
// passes it to the client-side PostcareSendButton, so the modal
// opens instantly with the exact text the client will receive. No
// new fetch at button-click time; no auto-send; no completion-event
// coupling.
//
// Consultation branch: when the appointment's service modality is
// "consultation", the section adds explanatory copy ("consultations
// sometimes include a short electrolysis test treatment") AND wires
// the send modal to require an explicit "I performed electrolysis /
// test treatment" checkbox. The server action verifies the same flag
// independently; the checkbox is UX, not the security boundary.
//
// Missing-setup branch: when postcare_aftercare_text is empty, the
// section renders a "Postcare email is not configured yet" notice
// and a Configure postcare CTA (owner-only). Non-owners see "Ask the
// studio owner to configure postcare instructions." instead. The
// send button is not rendered in this state; the action would
// reject anyway, and the missing-setup case is what the practitioner
// actually needs to act on.
