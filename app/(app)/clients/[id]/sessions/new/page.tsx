import Link from "next/link";
import { clientDisplayName } from "@/lib/clients/identity";
import { clientAvatarInitials } from "@/lib/clients/profile-avatar";
import { getPinnedNotesForClient } from "@/lib/client-pinned-notes/queries";
import { notFound, redirect } from "next/navigation";
import {
  getClientById,
  requirePractitionerWithStudio,
} from "@/lib/supabase/queries";
import { localLongDate } from "@/lib/booking/tz";
import {
  buildLastSessionSummary,
  type LastSessionSummary,
} from "@/lib/sessions/clinical-summary";
import { loadLastChartedTreatment } from "@/lib/sessions/last-treatment-loader";
import {
  blocklessTreatmentCopy,
  toClinicalSummaryBlocks,
} from "@/lib/sessions/point-of-care-memory";
import {
  AreaSummaries,
  FromLastVisitForToday,
} from "@/components/last-session-summary";
import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { readOwnerBilling } from "@/lib/subscriptions/owner-billing";
import { readFreeAccessNotice } from "@/lib/commercial/owner-agreement";
import {
  type BillingPauseOwnerReason,
  type SessionStartRefusal,
  sessionStartRefusalCopy,
  classifyAppointmentForStart,
  isAppointmentUuid,
  appointmentPath,
  type StartAppointmentLookup,
} from "@/lib/sessions/session-start-refusal";
import { liveVisitCharts, modalitiesWithoutChart, separateChartPerTreatment } from "@/lib/sessions/visit-charts";
import { ModalityPicker } from "./ModalityPicker";
import { ChartWarnings } from "../[sessionId]/ChartWarnings";
import { SectionLabel } from "@/components/ui/section-label";
import { PinnedNotesReadonly } from "@/components/pinned-notes-readonly";
import { FOCUS_RING } from "@/components/ui/control-base";

export default async function NewSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ appointment_id?: string; refused?: string }>;
}) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const { studio, practitioner } = await requirePractitionerWithStudio();
  const data = await getClientById(studio.id, id);
  if (!data) notFound();

  const appointmentId = isAppointmentUuid(sp.appointment_id) ? sp.appointment_id : null;
  const malformedAppointmentId = typeof sp.appointment_id === "string" && sp.appointment_id.length > 0 && !appointmentId;

  let refusal: SessionStartRefusal | null = malformedAppointmentId ? "appointment_missing" : null;
  let assignedName: string | null = null;
  let assigneeInactive = false;
  if (appointmentId) {
    const supabase = await createClient();
    const { data: appt, error: apptErr } = await supabase
      .from("appointments")
      .select(
        "studio_id, client_id, practitioner_id, practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name, active)",
      )
      .eq("id", appointmentId)
      .maybeSingle();
    if (apptErr) {
      console.error(JSON.stringify({ event: "session_new_appointment_precheck_failed", code: dbErrorCode(apptErr) }));
      refusal = "check_failed";
    } else {
      const decided = classifyAppointmentForStart(appt as StartAppointmentLookup | null, { studioId: studio.id, clientId: id, practitionerId: practitioner.id });
      refusal = decided.refusal;
      assignedName = decided.assignedName;
      assigneeInactive = decided.assigneeInactive;
    }
  }
  const visitCharts = appointmentId && !refusal
    ? liveVisitCharts(data.sessions.filter((s) => s.appointment_id === appointmentId))
    : [];
  const toStart = modalitiesWithoutChart(visitCharts, separateChartPerTreatment(studio));
  if (visitCharts[0] && toStart.length === 0) redirect(`/clients/${encodeURIComponent(id)}/sessions/${encodeURIComponent(visitCharts[0].id)}`);
  // Security: only the neutral billing pause is read from the link; appointment refusals are recomputed.
  if (!refusal && sp.refused === "billing_paused") refusal = "billing_paused";
  // Security: the owner's role and the pause reason come from the server, never from the link.
  let billingOwnerReason: BillingPauseOwnerReason | null = null;
  if (refusal === "billing_paused" && practitioner.role === "owner") {
    const { billing } = await readOwnerBilling(studio.id);
    const free = !billing || billing.canceled_at ? await readFreeAccessNotice(studio.id) : null;
    billingOwnerReason = free ? "free_access_ended" : billing?.canceled_at ? "canceled" : "unpaid";
  }

  const appointmentLinkable =
    !!appointmentId && refusal !== "appointment_missing";
  const refusalCopy = refusal ? sessionStartRefusalCopy(refusal, assignedName, { assigneeInactive, billingOwnerReason }) : null;
  const offerUnlinkedStart =
    refusal === "appointment_missing" || (refusal === "assigned_elsewhere" && assigneeInactive);

  const [{ treatment: lastTreatment, unavailable: lastVisitUnavailable }, pinnedNotes] = await Promise.all([
    loadLastChartedTreatment({ studioId: studio.id, sessions: data.sessions }),
    getPinnedNotesForClient(studio.id, id).catch(() => null),
  ]);

  let previousSummary: LastSessionSummary | null = null;
  let previousMeta: { startedAt: string; modality: string; sessionId: string } | null =
    null;
  let blocklessNote: string | null = null;
  if (lastTreatment) {
    previousSummary = buildLastSessionSummary({
      blocks: toClinicalSummaryBlocks(lastTreatment.blocks),
      nextSessionNote: lastTreatment.session.next_session_note ?? null,
    });
    previousMeta = {
      startedAt: lastTreatment.session.started_at,
      modality: lastTreatment.session.modality,
      sessionId: lastTreatment.session.id,
    };
    if (lastTreatment.blocks.length === 0) {
      blocklessNote = blocklessTreatmentCopy({
        modality: lastTreatment.session.modality,
        hasLiveElectrolysisEntries: (
          lastTreatment.session.electrolysis_entries ?? []
        ).some((e) => e.deleted_at == null),
      });
    }
  }

  const lastVisitCautions = lastVisitUnavailable ? "unavailable" : previousSummary?.watchLines ?? [];
  if (previousSummary) previousSummary = { ...previousSummary, watchLines: [] };

  const clientName = clientDisplayName(data.client);
  const sessionTitle = appointmentId || refusalCopy ? "New session" : "Walk-in session";
  const profileHref = `/clients/${encodeURIComponent(id)}`;
  const showContext = Boolean(previousSummary || pinnedNotes === null || pinnedNotes.length > 0);

  return (
    <div className="mx-auto flex max-w-[66.25rem] flex-col gap-5 md:gap-6">
      <header className="flex flex-col gap-2">
        <Link
          href={`/clients/${encodeURIComponent(id)}?tab=sessions`}
          className={`inline-flex min-h-11 min-w-0 items-center gap-1 self-start rounded-sm text-sm text-neutral-500 [overflow-wrap:anywhere] hover:text-neutral-900 dark:hover:text-neutral-100 ${FOCUS_RING}`}
        >
          <span aria-hidden="true">←</span> {clientName} / Sessions
        </Link>
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-full border border-neutral-200 bg-neutral-100 text-sm font-medium dark:border-neutral-700 dark:bg-neutral-800 md:size-14">
            {clientAvatarInitials(clientName)}
          </span>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{sessionTitle}</h1>
            <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
              {clientName} · {appointmentId && !refusalCopy ? "Booked appointment" : localLongDate(new Date(), studio.timezone)}
            </p>
          </div>
        </div>
      </header>

      <ChartWarnings allergies={data.client.allergies} lastVisitCautions={lastVisitCautions} />

      {refusalCopy && (
        <section
          role="status"
          data-testid="session-start-refusal"
          data-refusal={refusal ?? undefined}
          className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <h2 className="font-semibold">{refusalCopy.title}</h2>
          <p>{refusalCopy.body}</p>
          <div className="flex flex-wrap gap-4 pt-1">
            {appointmentLinkable ? (
              <Link href={appointmentPath(appointmentId)} className="inline-flex min-h-[44px] items-center font-medium hover:underline">
                Open the appointment
              </Link>
            ) : (
              <Link href="/calendar" className="inline-flex min-h-[44px] items-center font-medium hover:underline">
                Open the calendar
              </Link>
            )}
            {billingOwnerReason && (
              <Link href="/settings/subscription" className="inline-flex min-h-[44px] items-center font-medium hover:underline">
                Open Settings, Subscription
              </Link>
            )}
            {refusal === "check_failed" && appointmentId && (
              <Link
                href={`/clients/${encodeURIComponent(id)}/sessions/new?appointment_id=${encodeURIComponent(appointmentId)}`}
                className="inline-flex min-h-[44px] items-center font-medium hover:underline"
              >
                Try again
              </Link>
            )}
            {offerUnlinkedStart && (
              <Link href={`/clients/${encodeURIComponent(id)}/sessions/new`} className="inline-flex min-h-[44px] items-center font-medium hover:underline">
                Start a session without an appointment
              </Link>
            )}
            <Link href={profileHref} className="inline-flex min-h-[44px] min-w-0 items-center [overflow-wrap:anywhere] font-medium hover:underline">
              Back to {clientName}
            </Link>
          </div>
        </section>
      )}

      <div className={showContext && !refusalCopy ? "grid items-start gap-5 md:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]" : "grid items-start gap-5"}>
        {!refusalCopy && (
          <section aria-labelledby="choose-modality" className="flex min-w-0 flex-col gap-3">
            <h2 id="choose-modality" className="font-semibold">Choose a treatment modality</h2>
            <ModalityPicker clientId={id} appointmentId={appointmentId} charted={visitCharts.map((c) => c.modality)} />
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {visitCharts.length > 0
                ? "This appointment can have one chart for electrolysis and one for laser. The missing one opens as soon as you choose it."
                : "A new treatment record opens immediately after you choose a modality."}
            </p>
            <Link href={profileHref} className={`inline-flex min-h-11 items-center gap-2 self-start rounded-md border border-neutral-300 px-3 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900 ${FOCUS_RING}`}>
              <span aria-hidden="true">←</span> Back to client
            </Link>
          </section>
        )}
        {showContext && (
          <aside aria-label="Previous session context" className="grid min-w-0 gap-3 [overflow-wrap:anywhere]">
            {previousSummary && previousMeta && (
              <>
              <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900/50">
                <SectionLabel as="h2">
                  Last charted treatment
                </SectionLabel>
                <p>
                  <Link
                    href={`/clients/${encodeURIComponent(id)}/sessions/${previousMeta.sessionId}`}
                    className="font-medium hover:underline"
                  >
                    {localLongDate(new Date(previousMeta.startedAt), studio.timezone)}
                  </Link>
                  <span className="text-neutral-500 capitalize">
                    {" "}
                    · {previousMeta.modality}
                  </span>
                </p>
                {blocklessNote ? (
                  <div className="flex flex-col gap-2">
                    <p
                      data-testid="previous-context-blockless"
                      className="text-neutral-700 dark:text-neutral-300"
                    >
                      {blocklessNote}
                    </p>
                    <Link
                      href={`/clients/${encodeURIComponent(id)}/sessions/${previousMeta.sessionId}`}
                      className="self-start text-xs font-medium text-neutral-700 hover:underline dark:text-neutral-300"
                    >
                      Open full chart
                    </Link>
                  </div>
                ) : (
                  <AreaSummaries summary={previousSummary} />
                )}
              </section>
              <FromLastVisitForToday summary={previousSummary} />
              </>
            )}
            {pinnedNotes === null ? (
              <p role="status" className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
                Pinned notes unavailable. Reload to try again.
              </p>
            ) : (
              <PinnedNotesReadonly notes={pinnedNotes} />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
