import { getPinnedNotesForClient } from "@/lib/client-pinned-notes/queries";
import { ChartCheckout, ChartCheckoutButton, ChartActionBar, ChartFinishCheckout, ChartInsuranceNote, ChartPaymentDetails, ChartPaymentDue, ChartUnlinkedCheckout, FinishChartButton, VisitStateStrip, type ChartFinish } from "./ChartWorkspace";
import { paymentDueSummary, visitStates } from "./visit-states";
import { LastVisitBox } from "./LastVisitBox";
import { chartCheckoutEntry, chartPaymentBadge } from "./chart-checkout-entry";
import { appointmentPartPaid, getAppointmentPaymentStates } from "@/lib/billing/appointment-payment-state";
import styles from "./workspace.module.css";
import Link from "next/link";
import { finishPostcareSettings, loadVisitAftercareView } from "@/lib/postcare/visit-aftercare";
import { clientDisplayName } from "@/lib/clients/identity";
import { notFound } from "next/navigation";
import { startPerfSpan, timed } from "@/lib/observability/perf-timing";
import { eligibilityOnThisChart } from "@/lib/billing/visit-payment-chart";
import { liveVisitCharts, modalitiesWithoutChart, separateChartPerTreatment } from "@/lib/sessions/visit-charts";
import { OtherVisitCharts } from "@/components/other-visit-charts";
import { loadLinkableVisits } from "@/lib/sessions/link-chart-candidates";
import {
  getClientById,
  getRequestUserMetadata,
  sessionPerformerName,
  sessionRecordedByName,
  requirePractitionerWithStudio,
  getLaserTreatmentCountsForClient,
  getPriorLaserSessionCount,
  getRecentEntryForClient,
  getSessionAudit,
  getSessionForClient,
  getSessionWithBlocks,
} from "@/lib/supabase/queries";
import { LogLaserEntryForm } from "@/components/log-laser-entry-form";
import { LaserEntryRow } from "@/components/entry-row";
import { SessionPerformerLine } from "@/components/session-performer-line";
import { RevealOnOpen } from "@/components/reveal-on-open";
import { visitDetailToReveal } from "@/lib/record-keeping/detail-gaps";
import { toPerformerOptions } from "@/lib/sessions/performer-options";
import { CheckoutButton } from "@/components/checkout-button";
import { COLLECT_BALANCE_LABEL } from "@/lib/billing/part-paid";
import { SessionPaymentPrepareCard } from "@/components/session-payment-prepare-card";
import { loadVisitLedger, visitIsBilled, visitCopay } from "@/lib/billing/visit-payments";
import { historyLines, visitBalance, visitPaymentStatus } from "@/lib/billing/visit-payments-core";
import { visitMoneySummary } from "@/lib/billing/visit-money";
import { getSessionPaymentEligibility } from "@/lib/billing/session-payment-eligibility";
import { AftercareExplainedToggle } from "@/app/(app)/records/record-forms";
import { markAftercareExplainedAction } from "@/app/(app)/records/actions";
import { resolveTimeFormat, todayInTz } from "@/lib/booking/tz";
import { getAuthoritativeSessionPaymentAmount } from "@/lib/billing/authoritative-session-payment";
import { getAppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate-server";
import {
  executeSessionPaymentChargeAction,
  prepareSessionPaymentChargeAction,
  refundPaymentChargeAttemptAction,
  cancelReadySessionPaymentAction,
  sendPaymentChargeReceiptAction,
} from "./payment-actions";
import { getClientTags } from "@/lib/client-tags/queries";
import {
  getActiveTreatmentPlansForClient,
  getTreatmentPlanWithCount,
} from "@/lib/treatment-plans/queries";
import { getSessionNumberForClient } from "@/lib/treatment-time/queries";
import {
  getProbeLotInventory,
  getProbeLotSuggestions,
} from "@/lib/record-keeping/queries";
import { TreatmentPlanAttachment } from "@/components/treatment-plan-attachment";
import { TreatmentPlanBanner } from "@/components/treatment-plan-banner";
import type { LaserEntry } from "@/lib/types/database";
import { EditSessionStartedAt } from "./EditSessionStartedAt";
import { SessionEditHistory } from "./SessionEditHistory";
import { DeleteSessionForm } from "./DeleteSessionForm";
import { NextVisitNoteForm } from "./NextVisitNoteForm";
import { saveCareProvidedAction } from "./care-actions";
import { CareProvided } from "@/components/care-provided";
import { getCareProvided } from "@/lib/sessions/care-provided";
import { loadCareProvidedLabels } from "@/lib/sessions/care-provided-history";
import { CopyPreviousAreasPanel } from "./CopyPreviousAreasPanel";
import { ChartRailProvider } from "./chart-rail";
import { RemovePassButton } from "@/components/remove-pass-button";
import { previousVisitProbe } from "@/lib/sessions/previous-visit-probe";
import { recordedForReuse } from "@/lib/sessions/reuse-settings";
import { SessionBlocksView } from "./session-blocks-view";
import { draftScope } from "@/lib/note-drafts/scope";
import { isNativeMachineBlock } from "@/lib/machines/legacy-machine";
import { loadMultiplexOffer } from "@/lib/machines/multiplex-offer";
import { readSoleMachine } from "@/lib/machines/sole-machine";
import { readStudioMachineSwitches } from "@/lib/machines/studio-machine-settings";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";
import { readingsForBlock, machinesByIds, type MachineDb, type RecordedReading } from "@/lib/machines/machine-queries";
import {
  addLaserEntryAction,
  deleteLaserEntryAction,
  updateNextSessionNoteAction,
  updateSessionPerformerAction,
} from "./actions";
import { createClient } from "@/lib/supabase/server";
import { readConvertClaims } from "@/lib/machines/multiplex-convert-claims";
import { readEarlierReadings } from "@/lib/machines/multiplex-earlier-readings-read";
import { chartingViewForPage } from "@/lib/charting/page-view";
import { ClassicViewOnly, NewViewOnlyStep } from "@/components/charting-view-context";
import { ChartingViewShell, ChartingViewToggle } from "@/components/charting-view-shell";
import { loadPreviousVisitNote } from "@/lib/sessions/previous-visit-note";
import {
  attachChartEntryToPlanAction,
  detachChartEntryFromPlanAction,
} from "../../treatment-plans-actions";
import {
  addClinicalNoteAction,
  reviseClinicalNoteAction,
} from "../../clinical-notes-actions";
import { buildClinicalNoteSections } from "@/lib/clinical-notes/section-data";
import { loadLastChartedTreatment } from "@/lib/sessions/last-treatment-loader";
import { buildPointOfCareMemory } from "@/lib/sessions/point-of-care-memory";
import { LastTreatmentMemoryCard } from "@/components/last-treatment-memory-card";
import { ChartWarnings } from "./ChartWarnings";
import {
  resolveFinishAppointmentState,
  chartingLabel,
  aftercareLabel,
  completionLabel,
  autoPostcareNote,
  postcareLabel,
} from "@/lib/sessions/finish-appointment";
import { MarkAppointmentCompleteControl } from "@/components/appointment/mark-complete-control";
import { PostcareSection } from "@/components/appointment/postcare-section";
import { shouldAutoSendPostcare } from "@/app/(app)/calendar/postcare-auto-send";
import { ClinicalNotesSection } from "@/components/clinical-notes-section";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import { readSettledFeeTax, settledInOtherCurrency } from "@/lib/billing/settled-fee-tax";
import {
  FAST_CHART_PARAM,
  resolveAutoEditBlockId,
} from "@/lib/sessions/fast-chart-start";
import { SectionLabel } from "@/components/ui/section-label";
import { SessionPhotos } from "./SessionPhotos";
import { SessionPhotoUpload } from "./SessionPhotoUpload";
import { signedSessionPhotos } from "./session-photos";
import { dbErrorCode } from "@/lib/logging/error-class";
import { chartEditedAfterCompletion } from "@/lib/sessions/chart-completion";
import { ASKED_MODALITY_PARAM, visitAlreadyCharted } from "@/lib/sessions/visit-already-charted";
import { completeSessionChartAction } from "./chart-completion-actions";
import { ChartCompletionControl } from "./ChartCompletionControl";

export default async function SessionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; sessionId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, sessionId } = await params;
  const query = (await searchParams) ?? {};
  const { practitioner, studio } = await timed("session-chart.identity", () =>
    requirePractitionerWithStudio(),
  );

  const domainSpan = startPerfSpan("session-chart.domain");

  const [clientData, session] = await timed("session-chart.core", () =>
    Promise.all([
      getClientById(studio.id, id, { includePrices: practitioner.role === "owner" }),
      getSessionForClient(studio.id, id, sessionId),
    ]),
  );

  if (!clientData || !session) notFound();

  const linkedAppointmentId = session.appointment_id ?? null;
  const isOwner = practitioner.role === "owner";
  const isFinalized =
    session.record_status === "finalized" || session.record_status === "void";

  const readBilledVisit = async (appointmentId: string) => {
    const visitBilled = await visitIsBilled(studio.id, appointmentId);
    const billedLedger = visitBilled ? await loadVisitLedger(studio.id, appointmentId) : null;
    return { visitBilled, billedLedger };
  };
  const readLinkedAppointment = async () => {
    const supabaseForDefault = await createClient();
    const result = await supabaseForDefault
      .from("appointments")
      .select(
        "duration_minutes, status, starts_at, ends_at, postcare_email_sent_at, postcare_email_failed_at, postcare_email_claimed_at, postcare_email_send_attempts, service:services(name, price_cents, modality), practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name)",
      )
      .eq("id", linkedAppointmentId)
      .eq("studio_id", studio.id)
      .eq("client_id", id)
      .maybeSingle();
    return result;
  };
  const readBlockChain = async () => {
    const blockData = await getSessionWithBlocks(sessionId);
    const nativeReadings: Record<string, { readings: RecordedReading[]; unavailable: boolean }> = {};
    const nativeUnitNames: Record<string, string> = {};
    if (blockData) {
      const nativeBlocks = blockData.blocks.filter((b) => b.deleted_at == null && isNativeMachineBlock(b));
      if (nativeBlocks.length > 0) {
        const db = (await createClient()) as unknown as MachineDb;
        await Promise.all(
          nativeBlocks.map(async (b) => {
            const got = await readingsForBlock(db, b.id, session.id);
            nativeReadings[b.id] = got.ok ? { readings: got.value, unavailable: false } : { readings: [], unavailable: true };
          }),
        );
        const ids = [...new Set([
          ...nativeBlocks.flatMap((b) => b.studio_machine_id ? [b.studio_machine_id] : []),
          ...Object.values(nativeReadings).flatMap((n) => n.readings.map((r) => r.deviceId)),
        ])];
        if (ids.length > 0) {
          const named = await machinesByIds(db, studio.id, ids);
          if (named.ok) for (const m of named.value) nativeUnitNames[m.deviceId] = m.displayName;
        }
      }
    }
    return { blockData, nativeReadings, nativeUnitNames };
  };
  const readPreviousVisit = () =>
    loadPreviousVisitNote({
      studioId: studio.id,
      clientId: id,
      before: session.started_at,
    });
  const readCopyDescriptor = async () =>
    await (await createClient()).rpc("whole_session_copy_source_descriptor", {
      p_studio_id: studio.id,
      p_target_session_id: session.id,
    });
  const readElectrolysisContext = () =>
    Promise.all([
      readBlockChain(),
      createClient().then((db) => loadMultiplexOffer(db as unknown as MachineDb, studio.id)),
      createClient().then(async (db) => {
        const claims = await readConvertClaims(db, session.id);
        const earlier = claims.ok ? await readEarlierReadings(db, studio.id, session.id, claims.claims) : { ok: false, byNewId: {} };
        return { ...claims, earlier };
      }),
      readStudioMachineSwitches(studio.id, studioMachineRpc).then(async (read) => ({
        switches: read.kind === "on" ? read.settings : null,
        soleMachine: read.kind === "off" && !session.chart_completed_at ? await readSoleMachine((await createClient()) as unknown as MachineDb, studio.id) : null,
      })),
      getProbeLotSuggestions(studio.id),
      getProbeLotInventory(studio.id),
      getSessionNumberForClient(studio.id, id, session.id),
      getPriorLaserSessionCount(studio.id, id, session.started_at),
    ]).then(([blockChain, multiplexOffer, convertRead, { switches: machineSwitches, soleMachine }, probeLotSuggestions, probeLotInventory, runningTotal, priorLaserCount]) => ({
      blockChain, multiplexOffer, convertRead, machineSwitches, soleMachine, probeLotSuggestions, probeLotInventory, runningTotal, priorLaserCount,
    }));

  const [
    sessionPhotos,
    lastEntry,
    treatmentCounts,
    audit,
    clientTags,
    clinicalNoteSections,
    sessionPaymentEligibility,
    pricedForPage,
    settlementLoad,
    apptResult,
    electrolysisContext,
    [activePlansForClient, attachedPlan],
    previousVisit,
    lastTreatmentResult,
    copyDescriptorResult,
    checkoutSaleTax,
    chartEdited,
    { visitBilled, billedLedger },
    visitInsurance,
    visitAftercare,
    chartingInitialView,
    pinned,
    chartPayment,
    linkableVisits,
    careProvided,
  ] = await Promise.all([
    timed("session-chart.photos", () =>
      signedSessionPhotos({ studioId: studio.id, clientId: id, sessionId: session.id }),
    ),
    !isFinalized
      ? timed("session-chart.recent-entry", () =>
          getRecentEntryForClient(studio.id, id, session.modality),
        )
      : Promise.resolve(null),
    !isFinalized && session.modality === "laser"
      ? timed("session-chart.treatment-counts", () =>
          getLaserTreatmentCountsForClient(studio.id, id),
        )
      : Promise.resolve({} as Awaited<ReturnType<typeof getLaserTreatmentCountsForClient>>),
    timed("session-chart.audit", () => getSessionAudit(session.id)),
    session.modality === "electrolysis"
      ? timed("session-chart.tags", () => getClientTags(studio.id, id))
      : Promise.resolve([]),
    timed("session-chart.clinical-notes", () =>
      buildClinicalNoteSections(id, { historyLimit: 10 }),
    ),
    isOwner
      ? timed("session-chart.payment-eligibility", () =>
          getSessionPaymentEligibility({ studioId: studio.id, sessionId: session.id }),
        )
      : Promise.resolve(null),
    isOwner
      ? timed("session-chart.payment-amount", () =>
          getAuthoritativeSessionPaymentAmount({
            studioId: studio.id,
            sessionId: session.id,
            studioTimezone: studio.timezone,
            viewerIsOwner: isOwner,
          }),
        )
      : Promise.resolve(null),
    isOwner && linkedAppointmentId
      ? timed("session-chart.settlements", () =>
          getAppointmentSettlements(studio.id, [linkedAppointmentId], isOwner),
        )
      : Promise.resolve(null),
    linkedAppointmentId
      ? timed("session-chart.appointment", readLinkedAppointment)
      : Promise.resolve(null),
    session.modality === "electrolysis"
      ? timed("session-chart.electrolysis-context", readElectrolysisContext)
      : Promise.resolve(null),
    timed("session-chart.plans", () =>
      Promise.all([
        getActiveTreatmentPlansForClient(studio.id, id),
        session.treatment_plan_id
          ? getTreatmentPlanWithCount(studio.id, session.treatment_plan_id)
          : Promise.resolve(null),
      ]),
    ),
    timed("session-chart.previous-note", readPreviousVisit),
    timed("session-chart.last-treatment", () =>
      loadLastChartedTreatment({
        studioId: studio.id,
        sessions: clientData.sessions,
        before: session.started_at,
        excludeSessionId: session.id,
      }),
    ),
    !isFinalized && session.modality === "electrolysis"
      ? timed("session-chart.copy-descriptor", readCopyDescriptor)
      : Promise.resolve({ data: null, error: null }),
    isOwner
      ? timed("session-chart.sale-tax", () => getAppointmentSaleTax(studio.id, linkedAppointmentId))
      : Promise.resolve(null),
    timed("session-chart.chart-edited", () =>
      chartEditedAfterCompletion(session.id, session.chart_completed_at ?? null),
    ),
    isOwner && linkedAppointmentId
      ? timed("session-chart.visit-bill", () => readBilledVisit(linkedAppointmentId))
      : Promise.resolve({ visitBilled: false, billedLedger: null }),
    isOwner && linkedAppointmentId
      ? timed("session-chart.visit-insurance", () => visitCopay(studio.id, linkedAppointmentId))
      : Promise.resolve(null),
    linkedAppointmentId
      ? timed("session-chart.aftercare", () =>
          createClient().then((db) => loadVisitAftercareView(db, linkedAppointmentId, studio)),
        )
      : Promise.resolve(null),
    timed("session-chart.view", () => chartingViewForPage(getRequestUserMetadata)),
    timed("session-chart.pinned", () => getPinnedNotesForClient(studio.id, id).catch(() => null)),
    isOwner && linkedAppointmentId
      ? timed("session-chart.payment-state", () =>
          getAppointmentPaymentStates(studio.id, [linkedAppointmentId], studio.timezone, isOwner)
            .then((states) => ({ state: states.get(linkedAppointmentId) ?? null, partPaid: appointmentPartPaid(states, linkedAppointmentId) }))
            .catch(() => null),
        )
      : Promise.resolve(null),
    isOwner && !linkedAppointmentId && !isFinalized
      ? timed("session-chart.linkable-visits", () =>
          createClient().then((db) => loadLinkableVisits(db, {
            studioId: studio.id,
            clientId: id,
            practitionerId: session.practitioner_id,
            chartStartedAt: session.started_at,
            onlyModality: separateChartPerTreatment(studio) ? session.modality : null,
            timezone: studio.timezone,
            timeFormat: resolveTimeFormat(studio),
          })),
        )
      : Promise.resolve(null),
    timed("session-chart.care-provided", () => getCareProvided(studio.id, session.id).catch(() => "unavailable" as const)),
  ]);

  const sessionEntryIds = new Set([
    ...session.electrolysis_entries.map((e) => e.id),
    ...session.laser_entries.map((e) => e.id),
  ]);
  const lastEntryNotFromThisSession =
    lastEntry && !sessionEntryIds.has(lastEntry.id) ? lastEntry : null;
  const sessionPaymentAmount = pricedForPage?.ok ? pricedForPage.result : null;
  const settlementQuotedAmountCents =
    sessionPaymentAmount?.kind === "resolved"
      ? sessionPaymentAmount.amountCents
      : sessionPaymentAmount?.kind === "free"
        ? 0
        : null;
  let apptContext: {
    status: string | null;
    endsAt: string | null;
    postcareSentAt: string | null;
    postcareFailedAt: string | null;
    postcareClaimedAt: string | null;
    postcareSendAttempts: number;
    duration: number | null;
    serviceName: string | null;
    serviceModality: string | null;
    startsAt: string | null;
    practitionerName: string | null;
  } | null = null;

  const liveSettlement =
    settlementLoad?.ok && linkedAppointmentId
      ? (settlementLoad.byAppointmentId.get(linkedAppointmentId) ?? null)
      : null;

  const settledFeeTax = await readSettledFeeTax(studio.id, liveSettlement);

  const billedMoney = billedLedger?.ok ? visitMoneySummary(billedLedger.ledger) : null;
  const billedCurrency = billedLedger?.ok ? (billedLedger.ledger.bill?.currency ?? null) : null;
  const billedEntries = billedLedger?.ok ? historyLines(billedLedger.ledger) : undefined;
  const billedPaymentStatus = billedLedger?.ok ? visitPaymentStatus(billedLedger.ledger) : null;
  const billedStillToCollectCents = billedLedger?.ok ? (visitBalance(billedLedger.ledger)?.owedCents ?? null) : null;

  if (linkedAppointmentId) {
    const { data: apptRow, error: apptErr } = apptResult as NonNullable<typeof apptResult>;
    if (apptErr) {
      console.error(
        JSON.stringify({
          event: "session_payment_default_amount_read_failed",
          appointment_id: linkedAppointmentId,
          code: dbErrorCode(apptErr),
        }),
      );
    }
    {
      const row = apptRow as Record<string, unknown> | null;
      const svc = row?.service;
      const svcOne = (Array.isArray(svc) ? svc[0] : svc) as
        | { name?: string | null; modality?: string | null }
        | null;
      const prac = row?.practitioner;
      const pracOne = (Array.isArray(prac) ? prac[0] : prac) as
        | { display_name?: string | null }
        | null;
      apptContext = row
        ? {
            status: (row.status as string | null) ?? null,
            endsAt: (row.ends_at as string | null) ?? null,
            postcareSentAt: (row.postcare_email_sent_at as string | null) ?? null,
            postcareFailedAt: (row.postcare_email_failed_at as string | null) ?? null,
            postcareClaimedAt: (row.postcare_email_claimed_at as string | null) ?? null,
            postcareSendAttempts:
              (row.postcare_email_send_attempts as number | null) ?? 0,
            duration: typeof row.duration_minutes === "number" ? row.duration_minutes : null,
            serviceName: svcOne?.name ?? null,
            serviceModality: svcOne?.modality ?? null,
            startsAt: (row.starts_at as string | null) ?? null,
            practitionerName: pracOne?.display_name ?? null,
          }
        : null;
    }

    const svcEmbed = (apptRow as { service?: unknown } | null)?.service;
    const svcObj = (Array.isArray(svcEmbed) ? svcEmbed[0] : svcEmbed) as {
      name?: string | null;
      price_cents?: number | null;
    } | null;
  }

  const finishPostcare = finishPostcareSettings(studio, visitAftercare);
  const blockData = electrolysisContext?.blockChain.blockData ?? null;
  const nativeReadings: Record<string, { readings: RecordedReading[]; unavailable: boolean }> = electrolysisContext?.blockChain.nativeReadings ?? {};
  const nativeUnitNames: Record<string, string> = electrolysisContext?.blockChain.nativeUnitNames ?? {};
  const multiplexOffer = electrolysisContext?.multiplexOffer ?? null;
  const convertClaims = electrolysisContext?.convertRead?.claims ?? [];
  const convertClaimsOk = electrolysisContext?.convertRead?.ok ?? false;
  const earlierReadings = electrolysisContext?.convertRead?.earlier ?? { ok: false, byNewId: {} };
  const machineSwitches = electrolysisContext?.machineSwitches ?? null;
  const probeLotSuggestions = electrolysisContext?.probeLotSuggestions ?? { byKey: {}, byLabel: {} };
  const probeLotInventory = electrolysisContext?.probeLotInventory ?? [];
  const runningTotal = electrolysisContext?.runningTotal ?? null;
  const priorLaserCount = electrolysisContext?.priorLaserCount ?? 0;

  const finishAppt = apptContext;
  const liveChartedCount =
    session.modality === "electrolysis"
      ? (blockData?.blocks ?? []).filter((b) => b.deleted_at == null).length
      : (session.laser_entries ?? []).filter((e) => e.deleted_at == null).length;

  const finishState = resolveFinishAppointmentState({
    chartedBlockCount: liveChartedCount,
    aftercareExplainedAt: session.aftercare_and_risks_explained_at ?? null,
    appointment: finishAppt
      ? {
          id: linkedAppointmentId as string,
          status: finishAppt.status ?? "",
          startsAt: finishAppt.startsAt,
          endsAt: finishAppt.endsAt,
        }
      : null,
    clientEmail: clientData.client.email ?? null,
    postcareConfigured: finishPostcare.configured,
    isOwner: practitioner.role === "owner",
    postcareSentAt: finishAppt?.postcareSentAt ?? null,
    postcareFailedAt: finishAppt?.postcareFailedAt ?? null,
    postcareClaimedAt: finishAppt?.postcareClaimedAt ?? null,
    postcareSendAttempts: finishAppt?.postcareSendAttempts ?? 0,
    serviceModality: finishAppt?.serviceModality ?? null,
    nowMs: Date.now(),
  });

  function defaultAreaForPlan(plan: {
    treatment_areas: string[] | null;
    primary_area: string | null;
  } | null): string | null {
    if (!plan) return null;
    if (plan.treatment_areas && plan.treatment_areas.length > 0) {
      return plan.treatment_areas[0] ?? null;
    }
    return plan.primary_area ?? null;
  }
  const defaultPrimaryArea: string | null =
    defaultAreaForPlan(attachedPlan) ??
    (activePlansForClient.length === 1
      ? defaultAreaForPlan(activePlansForClient[0] ?? null)
      : null);

  const fromLastVisit = previousVisit.note;
  const lastTreatment = lastTreatmentResult.treatment;

  const noteHead = (kind: "consultation" | "skin_hair_analysis") => {
    const section = clinicalNoteSections.find((s) => s.kind === kind);
    const latest = section?.notes.find((n) => !n.is_superseded) ?? null;
    return latest
      ? {
          occurredAt: latest.occurred_at,
          body: latest.body,
          authorName: latest.author_name,
          total: section?.total ?? 1,
        }
      : null;
  };
  const lastCare = lastTreatment
    ? ((await loadCareProvidedLabels(studio.id, [lastTreatment.session.id]).catch(() => null))?.get(lastTreatment.session.id) ?? null)
    : null;
  const pointOfCareMemory = lastTreatment
    ? buildPointOfCareMemory({
        session: {
          id: lastTreatment.session.id,
          started_at: lastTreatment.session.started_at,
          modality: lastTreatment.session.modality,
          next_session_note: lastTreatment.session.next_session_note ?? null,
        },
        blocks: lastTreatment.blocks,
        consultationNote: noteHead("consultation"),
        skinHairNote: noteHead("skin_hair_analysis"),
        planAlreadyShown: fromLastVisit,
        supersededByEmptySession: lastTreatment.supersededByEmptySession,
        careProvided: lastCare,
        hasLiveElectrolysisEntries:
          (lastTreatment.session.electrolysis_entries ?? []).some(
            (e) => e.deleted_at == null,
          ),
      })
    : null;
  const lastVisitCautions = lastTreatmentResult.unavailable ? "unavailable" : pointOfCareMemory?.watchLines ?? [];

  const { data: copyDescriptor } = copyDescriptorResult;
  const canCopyFromPrevious = Boolean(
    (copyDescriptor as { eligible?: boolean } | null)?.eligible,
  );
  const copySourceStartedAt =
    (copyDescriptor as { source_started_at?: string } | null)?.source_started_at ??
    null;

  const autoEditBlockId = resolveAutoEditBlockId(
    query[FAST_CHART_PARAM],
    (blockData?.blocks ?? [])
      .filter((b) => b.deleted_at == null)
      .map((b) => b.id),
  );

  const clientShownName = clientDisplayName(clientData.client);
  const clientFirstName = clientShownName.split(/\s+/)[0] || clientShownName;
  const priorLaserClause =
    priorLaserCount > 0
      ? ` · ${priorLaserCount} laser session${priorLaserCount === 1 ? "" : "s"} previously`
      : "";

  domainSpan.end();

  const savedBlocks = (blockData?.blocks ?? []).filter(b => b.deleted_at == null);
  const chartPaymentState = chartPayment?.state ?? null;
  const paymentBadge = chartPaymentBadge(chartPaymentState, Boolean(chartPayment?.partPaid));
  const chartBlockCount = session.modality === "electrolysis" ? savedBlocks.length : session.laser_entries.length;
  const revealed = visitDetailToReveal(query.focus, {
    id: session.id,
    modality: session.modality,
    performerId: session.performed_by_practitioner_id ?? session.practitioner_id,
    areaCount: chartBlockCount,
    readOnly: isFinalized,
  });
  const dueCurrency = billedCurrency ?? sessionPaymentEligibility?.jurisdiction?.currency ?? null;
  const dueSummary = !dueCurrency || visitInsurance ? null
    : visitBilled ? (billedStillToCollectCents != null ? paymentDueSummary({ billedOwedCents: billedStillToCollectCents, currency: dueCurrency }) : null)
    : chartPaymentState === "settled_owing" || settlementQuotedAmountCents == null ? null
    : paymentDueSummary({ subtotalCents: settlementQuotedAmountCents, saleTax: checkoutSaleTax, currency: dueCurrency });
  const states = visitStates({
    appointmentStatus: linkedAppointmentId ? (finishAppt?.status ?? null) : null,
    chartedCount: chartBlockCount,
    chartComplete: session.chart_completion_tracked ? session.chart_completed_at != null : undefined,
    chartUnit: session.modality === "electrolysis" ? "block" : "entry",
    paymentBadge,
    partOwedCents: chartPayment?.partPaid?.owedCents ?? null,
    amountDue: dueSummary?.total ?? null,
  });
  const chartFinish: ChartFinish = {
    completion: session.chart_completion_tracked && !session.chart_completed_at
      ? { clientId: id, action: completeSessionChartAction }
      : undefined,
    sessionId: session.id,
    doneHref: `/clients/${id}?tab=sessions`,
    aftercareExplained: session.aftercare_and_risks_explained_at != null,
    finished: session.chart_completion_tracked === true && session.chart_completed_at != null,
  };
  const paymentNeedsAttention = sessionPaymentEligibility?.existingAttempts.some((attempt) =>
    attempt.receiptStatus === "sending" || attempt.receiptStatus === "failed" ||
    attempt.refundStatus === "pending_stripe" || attempt.stripeRefundStatus === "requires_action",
  ) ?? false;
  const bookedStart = finishAppt?.startsAt;
  const visitWhen = bookedStart && Date.parse(bookedStart) !== Date.parse(session.started_at)
    ? new Intl.DateTimeFormat("en-US", { timeZone: studio.timezone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
        .format(new Date(bookedStart)).replace(/, (\d{1,2}:)/, " · $1")
    : null;
  const modalityLabel = session.modality === "electrolysis" ? "Electrolysis" : session.modality === "laser" ? "Laser" : session.modality;
  const alreadyCharted = isFinalized ? null : visitAlreadyCharted(query[ASKED_MODALITY_PARAM], session, practitioner.id, sessionPerformerName({ practitioner_id: session.practitioner_id, performed_by_practitioner_id: null }, clientData.attributionRoster));
  const visitCharts = linkedAppointmentId
    ? liveVisitCharts(clientData.sessions.filter((s) => s.appointment_id === linkedAppointmentId))
    : [];
  const otherCharts = visitCharts.filter((c) => c.id !== session.id);
  const paymentEligibility = visitBilled
    ? sessionPaymentEligibility
    : eligibilityOnThisChart(sessionPaymentEligibility, chartPaymentState, otherCharts.length > 0);
  const pinnedNotes = pinned === null ? (
    <p role="status" className="text-sm">Pinned notes unavailable. Reload to try again.</p>
  ) : pinned.length > 0 ? (
    <section className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-50">
      <h2 className="font-semibold">Pinned notes</h2>
      {pinned.map(note => <p key={note.id} className="whitespace-pre-wrap">{note.text}</p>)}
    </section>
  ) : null;
  const unavailableNote = (
    <section
      role="status"
      className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100"
    >
      Could not load the note from the last visit. Reload to try again.
    </section>
  );
  const lastVisitDetails = pointOfCareMemory ? (
    <LastTreatmentMemoryCard
      clientId={id}
      memory={pointOfCareMemory}
      notesHref={`/clients/${id}?tab=notes`}
    />
  ) : null;
  const page = (
    <div className={`${styles.page} flex flex-col gap-8`}>
      <div className={`${styles.header} flex flex-col gap-3`}>
        <Link
          href={`/clients/${id}?tab=sessions`}
          className="text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          ← {clientShownName}<span className={styles.crumbTail}> / Sessions</span>
        </Link>
        <div className={`${styles.headRow} flex flex-wrap items-baseline justify-between gap-2`}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {linkedAppointmentId ? null : <p className={styles.eyebrow}>Walk-in visit</p>}
            <h1 className="text-3xl font-semibold tracking-tight capitalize">
              <span className={styles.clientName}>{clientShownName}</span>
              <span className={styles.oldTitle}>{session.modality} session</span>
            </h1>
            <p className={styles.service}>{[modalityLabel, visitWhen, finishAppt?.duration ? `${finishAppt.duration} min booked` : linkedAppointmentId ? "Booked appointment" : null].filter(Boolean).join(" · ")}</p>
            <ChartingViewToggle />
          </div>
          <ChartWarnings allergies={clientData.client.allergies} lastVisitCautions={lastVisitCautions}>
            {pinnedNotes && (
              <div className={styles.focusContext}>
                {pinnedNotes}
              </div>
            )}
          </ChartWarnings>
          {previousVisit.unavailable && <div className={styles.unreadNote}>{unavailableNote}</div>}
          <div className={`${styles.status} flex flex-wrap items-center gap-3`}>
            <VisitStateStrip states={states} placement="header" />
            <ChartCheckoutButton />
          </div>
          <div className={styles.started}>
            <EditSessionStartedAt
              sessionId={session.id}
              clientId={id}
              startedAtIso={session.started_at}
            />
          </div>
        </div>
        <SessionPerformerLine
          sessionId={session.id}
          clientId={id}
          practitioners={toPerformerOptions(clientData.practitioners)}
          initialPerformerId={
            session.performed_by_practitioner_id ?? session.practitioner_id
          }
          storedPerformerId={session.performed_by_practitioner_id}
          performerName={sessionPerformerName(session, clientData.attributionRoster)}
          recordedByName={sessionRecordedByName(session, clientData.attributionRoster)}
          startEditing={revealed?.field === "practitioner"}
          updatePerformerAction={updateSessionPerformerAction}
        />
        {runningTotal && !attachedPlan && (
          <p className={`${styles.currentOnly} text-sm text-neutral-600 dark:text-neutral-400`}>
            {runningTotal.sessionNumber === 1
              ? `First electrolysis session for ${clientFirstName}${priorLaserClause}`
              : `Electrolysis session ${runningTotal.sessionNumber} for ${clientFirstName}${priorLaserClause}`}
          </p>
        )}
        <SessionEditHistory
          startedAtOriginal={session.started_at_original}
          audit={audit}
          practitioners={clientData.practitioners}
        />
      </div>

      <div className={styles.belowHeader}>
      {alreadyCharted && (
        <section role="status" data-testid="visit-already-charted" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          {alreadyCharted}
        </section>
      )}
      {linkedAppointmentId && visitCharts.length > 0 && (
        <OtherVisitCharts
          clientId={id}
          appointmentId={linkedAppointmentId}
          others={otherCharts}
          missing={isFinalized ? [] : modalitiesWithoutChart(visitCharts, separateChartPerTreatment(studio))}
        />
      )}
      {isFinalized && (
        <section className="rounded-lg border border-stone-300 bg-stone-50 p-4 text-sm dark:border-stone-700 dark:bg-stone-900/40">
          <span className="inline-flex items-center rounded-full bg-stone-600 px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wider text-white">
            Archived record · read-only
          </span>
          <p className="mt-2 text-stone-800 dark:text-stone-200">
            This is an archived clinical record from an earlier trial of
            record finalization, which Hone no longer offers. The treatment
            recorded below is preserved exactly as it was; it cannot be edited or
            deleted. New sessions are ordinary editable records.
          </p>
        </section>
      )}

      <div className={styles.context}>
        {attachedPlan ? (
          <TreatmentPlanBanner
            plan={attachedPlan}
            detachSlot={
              <TreatmentPlanAttachment
                sessionId={session.id}
                clientId={id}
                attachedPlan={{
                  id: attachedPlan.id,
                  name: attachedPlan.name,
                  status: attachedPlan.status,
                }}
                storedPlanId={session.treatment_plan_id}
                activePlans={[]}
                attachAction={attachChartEntryToPlanAction}
                detachAction={detachChartEntryFromPlanAction}
              />
            }
          />
        ) : (
          <TreatmentPlanAttachment
            sessionId={session.id}
            clientId={id}
            attachedPlan={null}
            storedPlanId={session.treatment_plan_id}
            activePlans={activePlansForClient.map((p) => ({
              id: p.id,
              name: p.name,
            }))}
            attachAction={attachChartEntryToPlanAction}
            detachAction={detachChartEntryFromPlanAction}
          />
        )}
        <LastVisitBox note={fromLastVisit} session={previousVisit.session} clientId={id} details={lastVisitDetails} unavailable={previousVisit.unavailable} />
      </div>
      <aside className={styles.previous}>
        <ClassicViewOnly>
          {lastVisitDetails}
          {previousVisit.unavailable ? unavailableNote : null}
          {!isFinalized &&
            session.modality === "electrolysis" &&
            blockData &&
            blockData.blocks.length === 0 &&
            canCopyFromPrevious ? (
              <CopyPreviousAreasPanel
                clientId={id}
                sessionId={session.id}
                sourceStartedAt={copySourceStartedAt}
              />
            ) : null}
        </ClassicViewOnly>
      </aside>
      <div className={styles.editor}>
      <div className={styles.chartBody}>
      <details className={`${styles.consult} group rounded-lg border border-neutral-200 dark:border-neutral-800`}>
        <summary className="flex min-h-[44px] cursor-pointer items-center justify-between px-5 py-3 text-lg font-medium">
          Consultation &amp; skin/hair analysis
          <span className="text-xs font-normal text-neutral-500 group-open:hidden">
            Tap to open
          </span>
        </summary>
        <div className="px-5 pb-5">
          <ClinicalNotesSection
            clientId={id}
            variant="compact"
            sections={clinicalNoteSections}
            addAction={addClinicalNoteAction}
            reviseAction={reviseClinicalNoteAction}
            profileHref={`/clients/${id}?tab=notes`}
            printHref={`/clients/${id}/clinical-notes/print`}
          />
        </div>
      </details>

      <div id="chart-treatment" className="flex min-w-0 flex-col gap-4">
      {session.modality === "electrolysis" && blockData ? (
        <SessionBlocksView
          sessionId={session.id}
          clientId={id}
          blocks={blockData.blocks}
          priorProbe={lastTreatment?.session.modality === "electrolysis"
            ? previousVisitProbe(lastTreatment.blocks, probeLotInventory)
            : null}
          lastVisit={lastTreatmentResult.unavailable ? "unavailable"
            : lastTreatment?.session.modality === "electrolysis"
              ? { sessionId: lastTreatment.session.id, startedAt: lastTreatment.session.started_at, recorded: recordedForReuse(lastTreatment.blocks) }
              : null}
          canCopyLastVisit={!isFinalized && (copyDescriptorResult.error ? "unavailable" : canCopyFromPrevious)}
          chartFinished={isFinalized || session.chart_completed_at != null}
          nativeReadings={nativeReadings}
          nativeUnitNames={nativeUnitNames}
          orphanEntries={blockData.orphan_entries}
          clientTagLabels={clientTags.map((t) => t.label)}
          probeLotSuggestions={probeLotSuggestions}
          probeLotInventory={probeLotInventory}
          defaultPrimaryArea={defaultPrimaryArea}
          defaultMachineFrequency={practitioner.default_machine_frequency ?? null}
          autoEditBlockId={autoEditBlockId}
          startAdding={revealed?.field === "treatment_area"}
          multiplexOffer={multiplexOffer}
          convertClaims={convertClaims}
          convertClaimsOk={convertClaimsOk}
          convertCheckFailed={electrolysisContext !== null && !convertClaimsOk}
          earlierReadings={earlierReadings}
          openMachineForNewArea={machineSwitches !== null}
          soleMachine={electrolysisContext?.soleMachine ?? null}
          machineSwitches={machineSwitches}
          draftScope={isFinalized ? null : draftScope(practitioner.id, studio.id)}
        />
      ) : (
        <>
          {!isFinalized && (
            <LogLaserEntryForm
              sessionId={session.id}
              clientId={id}
              lastEntry={lastEntryNotFromThisSession as LaserEntry | null}
              treatmentCounts={treatmentCounts}
              action={addLaserEntryAction}
            />
          )}
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-medium">
              Entries this session
              <span className="ml-2 text-sm font-normal text-neutral-500">
                {session.laser_entries.length}
              </span>
            </h2>
            <LaserEntriesSection
              clientId={id}
              sessionId={session.id}
              entries={session.laser_entries}
            />
          </section>
        </>
      )}
      {revealed && <RevealOnOpen targetId={revealed.targetId} />}

      </div>
      <div id="chart-photos" className={`${styles.photoCard} empty:hidden`}>
        {!isFinalized && (
          <div className={styles.photos}>
            <SessionPhotoUpload clientId={id} sessionId={session.id} />
          </div>
        )}
        <SessionPhotos clientId={id} photos={sessionPhotos} />
      </div>

      {careProvided === "unavailable" && (
        <section className="flex flex-col gap-1 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
          <h3 className="text-sm font-medium">Care provided</h3>
          <p className="text-sm text-red-700 dark:text-red-400" role="alert" data-testid="care-provided-unavailable">
            Care provided could not be loaded. Reload the page.
          </p>
        </section>
      )}

      {careProvided !== "unavailable" && (careProvided.shortcuts.length > 0 || careProvided.actions.length > 0) && (
        <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
          <CareProvided
            sessionId={session.id}
            clientId={id}
            shortcuts={careProvided.shortcuts}
            actions={careProvided.actions}
            action={saveCareProvidedAction}
            readOnly={isFinalized}
          />
        </section>
      )}

      <section id="chart-next" className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
        <div>
          <h2 className="text-lg font-medium">For next visit</h2>
          <p data-intro="" className="text-sm text-neutral-500">
            Anything to remember, watch, or do differently next time. Shown to
            you when {clientFirstName} comes back.
          </p>
        </div>
        {isFinalized ? (
          <p className="whitespace-pre-wrap text-sm text-neutral-800 dark:text-neutral-200">
            {session.next_session_note?.trim()
              ? session.next_session_note
              : "No next-visit note."}
          </p>
        ) : (
          <NextVisitNoteForm
            sessionId={session.id}
            clientId={id}
            initialNote={session.next_session_note ?? ""}
            action={updateNextSessionNoteAction}
          />
        )}
      </section>

      <section
        id="finish-appointment"
        data-testid="finish-appointment"
        className="flex flex-col gap-4 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800"
      >
        <NewViewOnlyStep n={4} title="Aftercare" />
        <div data-intro="">
          <h2 className="text-lg font-medium">Finish appointment</h2>
          <p className="text-sm text-neutral-500">
            Review the visit, complete the appointment, and send postcare before
            leaving.
          </p>
        </div>

        <div data-chart-status="" className="flex flex-col gap-1 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <SectionLabel>
            Treatment chart
          </SectionLabel>
          <span
            data-testid="finish-charting-status"
            className={
              finishState.charting === "charted"
                ? "text-sm text-neutral-700 dark:text-neutral-300"
                : "text-sm text-amber-800 dark:text-amber-300"
            }
          >
            {chartingLabel(finishState.charting)}
          </span>
        </div>

        <div data-aftercare={isFinalized ? "read" : "mark"} className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <SectionLabel>
            Risks &amp; aftercare explained
          </SectionLabel>
          <span
            data-testid="finish-aftercare-status"
            className="text-sm text-neutral-700 dark:text-neutral-300"
          >
            {aftercareLabel(finishState.aftercare)}
          </span>
          {!isFinalized && (
            <AftercareExplainedToggle
              sessionId={session.id}
              explainedAt={session.aftercare_and_risks_explained_at ?? null}
              action={markAftercareExplainedAction}
            />
          )}
        </div>

        <div data-completion={finishState.completion.kind} className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <SectionLabel>
            Appointment completed
          </SectionLabel>
          <span
            data-testid="finish-completion-status"
            className={
              finishState.completion.kind === "completed"
                ? "text-sm font-medium text-green-700 dark:text-green-400"
                : "text-sm text-neutral-700 dark:text-neutral-300"
            }
          >
            {completionLabel(finishState.completion)}
          </span>
          {(() => {
            const eligibility = shouldAutoSendPostcare({
              deliveryMode: finishPostcare.deliveryMode,
              status: "completed",
              serviceModality: finishAppt?.serviceModality ?? null,
              clientEmail: clientData.client.email ?? null,
              aftercareText: finishPostcare.aftercareText,
            });
            const note = autoPostcareNote(finishPostcare.deliveryMode, finishState.completion.kind, eligibility);
            return note ? (
              <p
                data-testid="finish-auto-postcare-note"
                data-auto-postcare={eligibility.ok ? "will_send" : "will_not_send"}
                className="text-xs text-neutral-600 dark:text-neutral-400"
              >
                {note}
              </p>
            ) : null;
          })()}
          {!isFinalized &&
            linkedAppointmentId &&
            (finishState.completion.kind === "ready" ||
              finishState.completion.kind === "before_start") && (
              <MarkAppointmentCompleteControl
                appointmentId={linkedAppointmentId}
                startsAt={finishState.completion.startsAt}
                notStartedHint="You can complete it once the appointment start time passes: this updates on its own."
                label="Complete appointment"
                block
              />
            )}
        </div>

        <div data-postcare="" className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          {finishState.postcare.kind === "unlinked" ? (
            <>
              <SectionLabel>
                Postcare email
              </SectionLabel>
              <span
                data-testid="finish-postcare-status"
                className="text-sm text-neutral-700 dark:text-neutral-300"
              >
                {postcareLabel(finishState.postcare)}
              </span>
            </>
          ) : (
            !isFinalized &&
            linkedAppointmentId && (
              <PostcareSection
                clientEmail={clientData.client.email ?? null}
                appointmentStatus={apptContext?.status ?? null}
                appointmentId={linkedAppointmentId}
                studioName={studio.name}
                studioEmail={
                  (studio.postcare_contact_email?.trim() ||
                    studio.owner_email) ?? null
                }
                studioTimezone={studio.timezone}
                aftercareText={visitAftercare?.aftercareText ?? studio.postcare_aftercare_text}
                visit={visitAftercare}
                warningSignsText={studio.postcare_warning_signs_text}
                productRecommendationsText={
                  studio.postcare_product_recommendations_text
                }
                reviewUrl={studio.postcare_review_url}
                reviewPromptText={studio.postcare_review_prompt_text}
                clientName={clientData.client.name}
                serviceName={apptContext?.serviceName ?? null}
                serviceModality={apptContext?.serviceModality ?? null}
                startsAt={apptContext?.startsAt ?? ""}
                practitionerName={apptContext?.practitionerName ?? null}
                postcareEmailSentAt={apptContext?.postcareSentAt ?? null}
                postcareEmailSendAttempts={
                  apptContext?.postcareSendAttempts ?? 0
                }
                postcareEmailClaimedAt={apptContext?.postcareClaimedAt ?? null}
                postcareEmailFailedAt={apptContext?.postcareFailedAt ?? null}
                isOwner={practitioner.role === "owner"}
              />
            )
          )}
        </div>

        <ChartCompletionControl
          sessionId={session.id}
          clientId={id}
          timezone={studio.timezone}
          completedAt={session.chart_completed_at ?? null}
          editedAfterCompletion={chartEdited}
          finishInWorkspace={!isFinalized}
          tracked={session.chart_completion_tracked === true}
        />

        <div className="flex flex-col gap-2 border-t border-neutral-200 pt-3 sm:flex-row sm:items-center dark:border-neutral-800">
          {isFinalized ? (
            <Link
              href={`/clients/${id}?tab=sessions`}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
            >
              Back to sessions
            </Link>
          ) : (
            <FinishChartButton finish={chartFinish} view="classic" />
          )}
        </div>
      </section>

      <ChartPaymentDue due={dueSummary} />
      <ChartFinishCheckout />
      {isOwner && !linkedAppointmentId && !isFinalized && (
        <ChartUnlinkedCheckout
          sessionId={session.id}
          clientId={id}
          visits={linkableVisits}
          pricePaidRecorded={(session.price_paid_cents ?? 0) > 0}
        />
      )}
      {!isFinalized && <ChartActionBar states={states} finish={chartFinish} />}
      </div>
      {isOwner && sessionPaymentEligibility && (
      <div id="session-payment">
        <ChartPaymentDetails needsAttention={paymentNeedsAttention}>
          <NewViewOnlyStep n={5} title="Session payment" />
          <SessionPaymentPrepareCard
            sessionId={session.id}
            clientId={id}
            eligibility={paymentEligibility ?? sessionPaymentEligibility}
            amountResult={sessionPaymentAmount}
            appointmentId={linkedAppointmentId}
            settledMethod={liveSettlement?.method ?? null}
            settledId={liveSettlement?.id ?? null}
            settledAmountCents={liveSettlement?.amountCents ?? null}
            settledQuotedCents={liveSettlement?.quotedAmountCents ?? null}
            settledSubtotalCents={liveSettlement?.subtotalCents ?? null}
            settledFeeTax={settledFeeTax}
            settledOtherCurrency={settledInOtherCurrency(liveSettlement?.currency, sessionPaymentEligibility.jurisdiction?.currency ?? null)}
            settlementQuotedAmountCents={settlementQuotedAmountCents}
            saleTax={checkoutSaleTax}
            canRecordSettlement={finishAppt?.status === "completed" && !visitBilled}
            canFinishAndWaive={finishAppt?.status === "confirmed" && finishState.completion.kind === "ready" && !visitBilled}
            visitBilled={visitBilled}
            insurance={visitBilled ? null : visitInsurance}
            insuranceNote={visitInsurance ? <ChartInsuranceNote insurance={visitInsurance} currency={dueCurrency} /> : null}
            collectBalance={linkedAppointmentId ? <CheckoutButton appointmentId={linkedAppointmentId} status="completed" label={COLLECT_BALANCE_LABEL} variant="compact" /> : null}
            billedMoney={billedMoney}
            billedCurrency={billedCurrency}
            billedStillToCollectCents={visitInsurance ? null : billedStillToCollectCents}
            billedPaymentStatus={billedPaymentStatus}
            billedEntries={billedEntries}
            isOwner={practitioner.role === "owner"}
            prepareAction={prepareSessionPaymentChargeAction}
            executeAction={executeSessionPaymentChargeAction}
            sendReceiptAction={sendPaymentChargeReceiptAction}
            refundAction={refundPaymentChargeAttemptAction}
            cancelReadyAction={cancelReadySessionPaymentAction}
          />
        </ChartPaymentDetails>
      </div>
      )}

      {!isFinalized && (
        <div className={`${styles.dangerZone} pt-6`}>
          <DeleteSessionForm sessionId={session.id} clientId={id} />
        </div>
      )}
      </div>
      </div>
    </div>
  );

  return (
    <ChartingViewShell
      key={session.id}
      initialView={chartingInitialView}
      summary={null}
    >
      <ChartCheckout
        resultAppointmentId={isOwner && (chartPaymentState === "paid" || chartPaymentState === "processing") ? linkedAppointmentId : null}
        entry={isOwner ? chartCheckoutEntry(sessionPaymentEligibility, chartPaymentState) : null}
      >
        <ChartRailProvider>{page}</ChartRailProvider>
      </ChartCheckout>
    </ChartingViewShell>
  );
}

function LaserEntriesSection({
  clientId,
  sessionId,
  entries,
}: {
  clientId: string;
  sessionId: string;
  entries: LaserEntry[];
}) {
  if (entries.length === 0) {
    return (
      <div className="rounded-lg border border-neutral-200 bg-white px-5 py-8 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900">
        No entries yet.
      </div>
    );
  }
  const sorted = [...entries].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  return (
    <ul className="flex flex-col gap-2">
      {sorted.map((e) => (
        <li key={e.id}>
          <LaserEntryRow
            entry={e}
            action={
              <RemovePassButton
                action={deleteLaserEntryAction}
                entryId={e.id}
                sessionId={sessionId}
                clientId={clientId}
                ariaLabel={sorted.length > 1 ? "Remove laser pass" : "Remove pass"}
              />
            }
          />
        </li>
      ))}
    </ul>
  );
}
