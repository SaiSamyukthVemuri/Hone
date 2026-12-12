import { createClient } from "@/lib/supabase/server";
import { readProfileIntelligenceBlocks } from "@/lib/clients/profile-intelligence-blocks";
import Link from "next/link";
import { orderByRecency } from "@/lib/sessions/charted-session";
import { PendingLink } from "@/components/pending-link";
import { studioPublishableKeyOk } from "@/lib/stripe/studio-publishable-key";
import { redirect } from "next/navigation";
import {
  buildLastSessionSummary,
  pickLastTreatment,
  pickNewestNonVoidSession,
  pickPreClientWatchPlanSource,
  type ClinicalSummaryBlock,
  type LastSessionSummary,
} from "@/lib/sessions/clinical-summary";
import {
  AreaSummaries,
  FromLastVisitForToday,
  hasFromLastVisitContent,
} from "@/components/last-session-summary";
import { TreatmentIntelligenceCard } from "@/components/treatment-intelligence-card";
import { LastVisitCard } from "@/components/last-visit-card";
import { ImportedTreatmentMemoryPanel, RememberToday } from "@/components/before-today-card";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { buildBeforeToday } from "@/lib/sessions/before-today";
import { getImportedTreatmentMemoriesForClient } from "@/lib/imported-treatment-memory";
import { attachStructuredAreas } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";

const BEFORE_TODAY_IMPORTED_CAP = 5;
import {
  buildTreatmentIntelligence,
  type IntelligenceBlockInput,
} from "@/lib/sessions/treatment-intelligence";
import {
  getAppointmentsForClientProfile,
  getClientById,
  requirePractitionerWithStudio,
  sessionPerformerName,
} from "@/lib/supabase/queries";
import { otherStudioRecordOrNotFound } from "@/components/other-studio-record-notice";
import { ClientAppointmentTimeline } from "@/components/client-appointment-timeline";
import { FITZPATRICK_TYPES } from "@/lib/constants";
import { SessionTimeline } from "@/components/session-timeline";
import {
  ElectrolysisEntryRow,
  LaserEntryRow,
} from "@/components/entry-row";
import { AddPricingForm } from "@/components/add-pricing-form";
import { ClientPinnedNotesCard } from "@/components/client-pinned-notes-card";
import { TreatmentPlansCard } from "@/components/treatment-plans-card";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { getActiveServices } from "@/lib/booking/queries";
import { resolveTimeFormat, todayInTz } from "@/lib/booking/tz";
import { formatStudioDate } from "@/lib/clients/last-visit";
import {
  getLatestIntakeForClient,
  getLatestSubmittedOrReviewedIntakeForClient,
  INTAKE_LINK_TTL_DAYS,
} from "@/lib/intake/queries";
import { computeFitzpatrickEstimate } from "@/lib/intake/fitzpatrick";
import { questionnaireForRow } from "@/lib/intake/questionnaire";
import { IntakeResendCard } from "./intake/IntakeResendCard";
import { StartAssistedIntakeButton } from "./intake/StartAssistedIntakeButton";
import { PortalAccessCard } from "./PortalAccessCard";
import {
  getPortalAccessSummary,
  getRecentPortalAccessEvents,
} from "@/lib/portal/queries";
import { computePortalPendingTasks } from "@/lib/portal/pending-tasks";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { computeIntakeLinkStatus } from "@/lib/intake/link-status";
import { getPinnedNotesForClient } from "@/lib/client-pinned-notes/queries";
import { getTreatmentPlansForClient } from "@/lib/treatment-plans/queries";
import { getPortalMessagesForPractitionerView } from "@/lib/portal-messages/queries";
import { getPortalMessageRepliesForPractitionerView } from "@/lib/portal-messages/replies-queries";
import { PortalMessagesCard } from "@/components/portal-messages-card";
import {
  checkConsentTemplatesForStudio,
  getLatestSignaturesForPractitionerView,
} from "@/lib/consent/queries";
import { ConsentSignaturesCard } from "@/components/consent-signatures-card";
import { getActiveCardForStudioClient } from "@/lib/payment-methods/queries";
import { PaymentMethodCard } from "@/components/payment-method-card";
import {
  archivePortalMessageAction,
  createPortalMessageAction,
  markPortalReplySeenAction,
} from "./portal-messages-actions";
import {
  getTotalTreatmentTime,
  getTreatmentTimeByArea,
  getTreatmentGoal,
} from "@/lib/treatment-time/queries";
import { TreatmentTimeCard } from "@/components/treatment-time-card";
import { upsertTreatmentGoalAction } from "./treatment-time-actions";
import { ProfileTabBar } from "@/components/profile-tab-bar";
import { sanitizeAppointmentReturnTo } from "@/lib/nav/appointment-return";
import { BookAppointment } from "./BookAppointment";
import { sanitizeDirectoryReturnTo } from "@/lib/nav/directory-return";
import {
  addClientPricingAction,
  deleteClientPricingAction,
} from "./actions";
import {
  addClientPinnedNoteAction,
  editClientPinnedNoteAction,
  removeClientPinnedNoteAction,
} from "./pinned-notes-actions";
import {
  closeTreatmentPlanAction,
  createTreatmentPlanAction,
  createTreatmentPlanStageAction,
  deleteTreatmentPlanStageAction,
  updateTreatmentPlanNotesAction,
  updateTreatmentPlanStageAction,
} from "./treatment-plans-actions";
import { updateClientPersonalNotesAction } from "./personal-notes-actions";
import { getClientPersonalNotes } from "@/lib/clients/personal-notes-queries";
import { ClientPersonalNotesEditor } from "@/components/client-personal-notes-editor";
import {
  addClinicalNoteAction,
  reviseClinicalNoteAction,
} from "./clinical-notes-actions";
import { buildClinicalNoteSections } from "@/lib/clinical-notes/section-data";
import { getClinicalNotesSummary } from "@/lib/clinical-notes/queries";
import { ClinicalNotesSection } from "@/components/clinical-notes-section";
import { noteDraftsEnabledFor } from "@/lib/note-drafts/enabled";
import { draftScope } from "@/lib/note-drafts/scope";
import { discardNoteDraftAction, saveNoteDraftAction } from "./note-draft-actions";
import { loadNoteDrafts } from "@/lib/note-drafts/load-drafts";
import { ClinicalNotesSummary } from "@/components/clinical-notes-summary";
import { updateClientBudgetContextAction } from "./budget-context-actions";
import { getClientBudgetContext } from "@/lib/budget/queries";
import {
  ClientBudgetCard,
  ClientBudgetCardUnavailable,
} from "@/components/client-budget-card";
import { ClientBirthdayCard } from "@/components/client-birthday-card";
import { startPerfSpan, timed } from "@/lib/observability/perf-timing";
import { requireLoadedForTab } from "./deferred-reads";
import { canViewClientBilling, isLegacyProfileTab, profileTabsFor, resolveProfileTab, type ProfileTab } from "@/lib/clients/profile-tabs";
import { clientAvatarInitials } from "@/lib/clients/profile-avatar";
import { clientDisplayName } from "@/lib/clients/identity";
import { getOverviewVisitAppointments } from "@/lib/clients/profile-appointments";
import { pickLastVisit, pickNextAppointment } from "@/lib/clients/profile-visits";
import { VisitSummary } from "./_profile/VisitSummary";
import { ClientInformationPanel } from "./_profile/ClientInformationPanel";
import { HealthFormsSummary } from "./_profile/HealthFormsSummary";
import { ProfileKeyValue, ProfilePanel, PROFILE_TEXT_ACTION } from "@/components/profile-panel";
import { summarizeConsent } from "@/lib/consent/signature-status";
import { NeedsAttention } from "./_profile/NeedsAttention";
import { PendingButton } from "@/components/pending-button";
import { buttonClasses } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";

function parseStudioToday(yyyymmdd: string): { month: number; day: number } {
  const parts = yyyymmdd.split("-");
  return {
    month: parseInt(parts[1] ?? "0", 10),
    day: parseInt(parts[2] ?? "0", 10),
  };
}

function logClinicalReadFailure(
  event: string,
  studioId: string,
  code: unknown,
  candidateCount: number,
): void {
  console.error(
    JSON.stringify({
      event,
      code: typeof code === "string" ? code : null,
      studio_id: studioId,
      candidate_count: candidateCount,
      at: new Date().toISOString(),
    }),
  );
}

function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function fitzpatrickLabel(value: number | null): string {
  if (value == null) return "Not set";
  const match = FITZPATRICK_TYPES.find((f) => f.value === value);
  return match ? match.label : String(value);
}

export default async function ClientCheatSheetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; create_plan?: string; returnTo?: string; book?: string; note?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { studio, practitioner } = await timed("client-profile.identity", () =>
    requirePractitionerWithStudio(),
  );
  const viewerCanSeeBilling = canViewClientBilling(practitioner.role);
  const directoryReturnTo = sanitizeDirectoryReturnTo(sp.returnTo);
  const autoOpenBooking = sp.book === "1";
  const resolved = resolveProfileTab(sp.tab, { isOwner: viewerCanSeeBilling });
  if (resolved.denied || isLegacyProfileTab(sp.tab)) {
    const q = new URLSearchParams();
    if (!resolved.denied && resolved.tab !== "overview") q.set("tab", resolved.tab);
    if (!resolved.denied && resolved.tab === "notes" && sp.create_plan === "1") q.set("create_plan", "1");
    if (!resolved.denied && resolved.tab === "notes" && sp.returnTo) q.set("returnTo", sp.returnTo);
    if (sp.book === "1") q.set("book", "1");
    if (sp.book === "1" && directoryReturnTo && !q.has("returnTo")) q.set("returnTo", directoryReturnTo);
    redirect(`/clients/${id}${q.size ? `?${q}` : ""}`);
  }
  const activeTab: ProfileTab = resolved.tab;
  const autoOpenCreatePlan = sp.create_plan === "1" && activeTab === "notes";
  const planReturnTo = sanitizeAppointmentReturnTo(sp.returnTo);

  const domain = startPerfSpan("client-profile.domain");
  const isOwner = canViewClientBilling(practitioner.role);
  const priceReads = { includePrices: isOwner };
  const data = await getClientById(studio.id, id, priceReads);

  if (!data) return otherStudioRecordOrNotFound("client", id, studio.id);

  const { client, pricing, sessions, practitioners, attributionRoster } = data;
  const clientDisplay = clientDisplayName(client);
  const sessionsByRecency = orderByRecency(sessions);
  const newestSession = pickNewestNonVoidSession(sessionsByRecency);
  const today = todayInTz(studio.timezone);

  const isOverview = activeTab === "overview";
  const needsIntake = isOverview || activeTab === "health" || activeTab === "messages";
  const isMessages = activeTab === "messages";
  const needsPortalMessages = isMessages;
  const isOwnerBilling = activeTab === "billing" && isOwner;
  const needsConsent = isOverview || isMessages || isOwnerBilling || activeTab === "health";
  const needsCard = isOwnerBilling;
  const needsSessionsData = activeTab === "sessions";
  const needsTreatmentPlans = activeTab === "notes";
  const needsPersonalNotes = activeTab === "notes";
  const needsPinnedNotes = isOverview || activeTab === "notes";
  const needsPortalMessageReplies = activeTab === "messages";
  const needsConsultationNotes = activeTab === "notes";

  const portalLoginUrl = studio.slug
    ? `${getRequiredAppOrigin()}/portal/login?studio=${encodeURIComponent(studio.slug)}`
    : `${getRequiredAppOrigin()}/portal/login`;
  const visitNowMs = Date.now();
  const [
    appointmentTimeline,
    services,
    intake,
    portalAccess,
    submittedIntake,
    pinnedNotes,
    treatmentPlans,
    treatmentTotals,
    treatmentByArea,
    treatmentGoal,
    personalNotes,
    portalMessages,
    portalMessageReplies,
    consentTemplatesCheck,
    consentLatestSignatures,
    activeCard,
    importedMemory,
    portalAccessEvents,
    overviewVisitAppointments,
    cardSetupKeyOk,
    noteDraftLoad,
  ] = await Promise.all([
    needsSessionsData
      ? getAppointmentsForClientProfile(studio.id, client.id)
      : Promise.resolve([] as Awaited<ReturnType<typeof getAppointmentsForClientProfile>>),
    getActiveServices(studio.id, priceReads),
    needsIntake
      ? getLatestIntakeForClient(studio.id, client.id)
      : Promise.resolve(null),
    isMessages
      ? getPortalAccessSummary(studio.id, client.id)
      : Promise.resolve({ lastLinkSentAt: null, lastSeenAt: null }),
    isOverview || activeTab === "notes"
      ? getLatestSubmittedOrReviewedIntakeForClient(studio.id, client.id)
      : Promise.resolve(null),
    needsPinnedNotes
      ? getPinnedNotesForClient(studio.id, client.id)
      : Promise.resolve([] as Awaited<ReturnType<typeof getPinnedNotesForClient>>),
    needsTreatmentPlans
      ? getTreatmentPlansForClient(studio.id, client.id)
      : Promise.resolve([] as Awaited<ReturnType<typeof getTreatmentPlansForClient>>),
    needsSessionsData
      ? getTotalTreatmentTime(studio.id, client.id)
      : Promise.resolve({ totalMinutes: 0, sessionCount: 0, lastSessionAt: null }),
    needsSessionsData
      ? getTreatmentTimeByArea(studio.id, client.id)
      : Promise.resolve([] as Awaited<ReturnType<typeof getTreatmentTimeByArea>>),
    needsSessionsData
      ? getTreatmentGoal(studio.id, client.id)
      : Promise.resolve(null),
    needsPersonalNotes
      ? getClientPersonalNotes(studio.id, client.id)
      : Promise.resolve(null),
    needsPortalMessages
      ? getPortalMessagesForPractitionerView(studio.id, client.id)
      : Promise.resolve([] as Awaited<ReturnType<typeof getPortalMessagesForPractitionerView>>),
    needsPortalMessageReplies
      ? getPortalMessageRepliesForPractitionerView(studio.id, client.id)
      : Promise.resolve([] as Awaited<ReturnType<typeof getPortalMessageRepliesForPractitionerView>>),
    needsConsent
      ? checkConsentTemplatesForStudio(studio.id, { includeCardAuthorization: isOwner })
      : Promise.resolve({ status: "ok", templates: [] } as Awaited<ReturnType<typeof checkConsentTemplatesForStudio>>),
    needsConsent
      ? getLatestSignaturesForPractitionerView(studio.id, client.id, { includeCardAuthorization: isOwner })
      : Promise.resolve([] as Awaited<ReturnType<typeof getLatestSignaturesForPractitionerView>>),
    needsCard
      ? getActiveCardForStudioClient(studio.id, client.id)
      : Promise.resolve(null),
    isOverview
      ? getImportedTreatmentMemoriesForClient(studio.id, client.id, {
          limit: BEFORE_TODAY_IMPORTED_CAP,
        })
      : Promise.resolve({ items: [], hasItems: false, totalFound: 0 }),
    isMessages
      ? getRecentPortalAccessEvents(studio.id, client.id, 5)
      : Promise.resolve([] as Awaited<ReturnType<typeof getRecentPortalAccessEvents>>),
    getOverviewVisitAppointments(studio.id, client.id, new Date(visitNowMs).toISOString()),
    needsCard ? studioPublishableKeyOk(studio.id) : Promise.resolve(true),
    needsConsultationNotes
      ? loadNoteDrafts(client.id, studio.id)
      : Promise.resolve({ status: "ok", drafts: [] } as Awaited<ReturnType<typeof loadNoteDrafts>>),
  ]);

  const noteDrafts = noteDraftLoad.status === "ok" ? noteDraftLoad.drafts : [];
  const draftsUnavailable = noteDraftLoad.status === "unavailable";

  const selfReportedFitzpatrick = submittedIntake &&
    questionnaireForRow(Object.hasOwn(submittedIntake, "questionnaire_snapshot")
      ? submittedIntake.questionnaire_snapshot
      : null).kind !== "invalid"
    ? computeFitzpatrickEstimate(
        (submittedIntake.responses ?? {}) as Record<string, unknown>,
      )
    : null;
  const practitionerNames: Record<string, string> = Object.fromEntries(
    practitioners.map((p) => [p.id, p.display_name?.trim() || p.email]),
  );

  const consentTemplatesUnavailable = consentTemplatesCheck.status === "unavailable";
  const consentTemplatesAll = consentTemplatesCheck.status === "ok" ? consentTemplatesCheck.templates : [];

  const portalPendingTasks = computePortalPendingTasks({
    intakeStatus: intake?.status ?? null,
    activeConsentTemplates: consentTemplatesAll,
    latestSignatures: consentLatestSignatures,
    portalMessages,
    consentUnavailable: consentTemplatesUnavailable,
  });

  const clinicalNoteSections =
    needsConsultationNotes
      ? await buildClinicalNoteSections(client.id, { historyLimit: 25 })
      : null;
  const budgetContext =
    needsConsultationNotes
      ? await getClientBudgetContext(client.id)
      : null;

  const lifetimeCents = sessions.reduce(
    (sum, s) => sum + (s.price_paid_cents ?? 0),
    0,
  );
  const sessionsWithPrice = sessions.filter(
    (s) => s.price_paid_cents != null,
  ).length;

  const recentSessions = sessionsByRecency.slice(0, 25);
  let lastTreatment: (typeof sessions)[number] | null = null;
  let lastTreatmentSummary: LastSessionSummary | null = null;
  let lastTreatmentBlocks: ClinicalSummaryBlock[] = [];
  let preClientWatchPlan: LastSessionSummary | null = null;
  let preClientWatchPlanAt: string | null = null;
  const needsLastTreatment = true;
  let clinicalHistoryUnavailable = false as boolean;
  type SummaryBlockRow = ClinicalSummaryBlock & {
    id: string;
    session_id: string;
    electrolysis_entries?:
      | Array<{ observation_chips: unknown; deleted_at: string | null }>
      | null;
  };
  let summaryBlockRows = null as SummaryBlockRow[] | null;

  let intelligenceUnavailable = false as boolean;
  type IntelBlockRow = Omit<
    IntelligenceBlockInput,
    "entry_hairs" | "observation_chips_list"
  > & {
    id: string;
    electrolysis_entries:
      | Array<{
          hairs_treated: number | null;
          observation_chips: unknown;
          deleted_at: string | null;
        }>
      | null;
  };
  let intelBlockRows = null as IntelBlockRow[] | null;

  let clinicalNotesSummary = null as Awaited<
    ReturnType<typeof getClinicalNotesSummary>
  > | null;
  let notesSummaryRejected = false as boolean;
  let notesSummaryThrown: unknown = undefined;

  await Promise.all([
    (async () => {
      if (isOverview) {
        clinicalNotesSummary = await getClinicalNotesSummary(client.id);
      }
    })().catch((err: unknown) => {
      notesSummaryRejected = true;
      notesSummaryThrown = err;
    }),
    (async () => {
      if (needsLastTreatment && recentSessions.length > 0) {
        const supabaseForSummary = await createClient();
        const { data: recentBlocks, error: recentBlocksError } = await supabaseForSummary
          .from("session_blocks")
          .select(
            "id, session_id, sort_order, block_name, primary_area, side, custom_area_detail, mode, apilus_modality, energy_level, minutes_performed, probe_label, probe_lot_number, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, electrolysis_entries(observation_chips, deleted_at)",
          )
          .eq("studio_id", studio.id)
          .in(
            "session_id",
            recentSessions.map((s) => s.id),
          )
          .is("deleted_at", null)
          .order("sort_order", { ascending: true });
        if (recentBlocksError) {
          logClinicalReadFailure(
            "client_profile_recent_blocks_read_failed",
            studio.id,
            dbErrorCode(recentBlocksError),
            recentSessions.length,
          );
          clinicalHistoryUnavailable = true;
        } else {
          summaryBlockRows = (recentBlocks ?? []) as SummaryBlockRow[];
        }
      }
    })().catch((err: unknown) => {
      logClinicalReadFailure(
        "client_profile_recent_blocks_read_failed",
        studio.id,
        dbErrorCode(err),
        recentSessions.length,
      );
      clinicalHistoryUnavailable = true;
    }),
    (async () => {
      if (sessions.length > 0) {
        const supabaseForIntel = await createClient();
        const intelRead = await readProfileIntelligenceBlocks<IntelBlockRow>(
          supabaseForIntel,
          studio.id,
          sessionsByRecency.slice(0, 200).map((sess) => sess.id),
        );
        if (!intelRead.ok) {
          logClinicalReadFailure(
            "client_profile_intelligence_blocks_read_failed",
            studio.id,
            intelRead.code,
            Math.min(sessions.length, 200),
          );
          intelligenceUnavailable = true;
        } else {
          intelBlockRows = intelRead.rows;
        }
      }
    })().catch((err: unknown) => {
      logClinicalReadFailure(
        "client_profile_intelligence_blocks_read_failed",
        studio.id,
        dbErrorCode(err),
        Math.min(sessions.length, 200),
      );
      intelligenceUnavailable = true;
    }),
  ]);
  if (notesSummaryRejected) {
    throw notesSummaryThrown;
  }

  await attachStructuredAreas(
    [...(summaryBlockRows ?? []), ...(intelBlockRows ?? [])],
    studio.id,
  );

  if (summaryBlockRows) {
    const blocksBySession = new Map<string, ClinicalSummaryBlock[]>();
    for (const block of summaryBlockRows) {
      const sessionId = block.session_id;
      const list = blocksBySession.get(sessionId) ?? [];
      list.push({
        ...block,
        observation_chips_list: (block.electrolysis_entries ?? [])
          .filter((e) => e.deleted_at == null)
          .map((e) => e.observation_chips),
      });
      blocksBySession.set(sessionId, list);
    }
    lastTreatment = pickLastTreatment(recentSessions, blocksBySession);
    if (lastTreatment) {
      lastTreatmentBlocks = blocksBySession.get(lastTreatment.id) ?? [];
      lastTreatmentSummary = buildLastSessionSummary({
        blocks: lastTreatmentBlocks,
        nextSessionNote:
          (lastTreatment as { next_session_note?: string | null })
            .next_session_note ?? null,
      });
    }
    const watchPlanSource = pickPreClientWatchPlanSource(
      recentSessions as Array<
        (typeof sessions)[number] & { next_session_note?: string | null }
      >,
      blocksBySession,
    );
    if (watchPlanSource) {
      preClientWatchPlanAt = watchPlanSource.started_at;
      preClientWatchPlan = buildLastSessionSummary({
        blocks: blocksBySession.get(watchPlanSource.id) ?? [],
        nextSessionNote: watchPlanSource.next_session_note ?? null,
      });
    }
  }

  const lastTreatmentPerformer = lastTreatment
    ? sessionPerformerName(lastTreatment, attributionRoster)
    : null;

  const lastTreatmentTotalMinutes = lastTreatmentBlocks.reduce(
    (sum, b) => sum + (b.minutes_performed ?? 0),
    0,
  );
  const lastTreatmentProbeLots = [
    ...new Set(
      lastTreatmentBlocks
        .map((b) => (b as { probe_lot_number?: string | null }).probe_lot_number?.trim())
        .filter((l): l is string => !!l),
    ),
  ];
  const lastTreatmentAftercareAt = lastTreatment
    ? ((lastTreatment as { aftercare_and_risks_explained_at?: string | null })
        .aftercare_and_risks_explained_at ?? null)
    : null;

  let treatmentIntelligence = buildTreatmentIntelligence({
    sessionsNewestFirst: sessions,
    blocks: [],
  });
  if (intelBlockRows) {
    treatmentIntelligence = buildTreatmentIntelligence({
      sessionsNewestFirst: sessions,
      blocks: intelBlockRows.map((b) => ({
        ...b,
        entry_hairs: (b.electrolysis_entries ?? [])
          .filter((e) => !e.deleted_at)
          .map((e) => e.hairs_treated),
        observation_chips_list: (b.electrolysis_entries ?? [])
          .filter((e) => !e.deleted_at)
          .map((e) => e.observation_chips),
      })),
    });
  }

  const beforeToday = buildBeforeToday({
    lastTreatment: lastTreatment
      ? {
          startedAt: lastTreatment.started_at,
          modality: lastTreatment.modality,
          areaNames: lastTreatmentSummary?.areas.map((a) => a.name) ?? [],
          aftercareExplainedAt:
            (lastTreatment as { aftercare_and_risks_explained_at?: string | null })
              .aftercare_and_risks_explained_at ?? null,
          blockLots: lastTreatmentBlocks.map(
            (b) =>
              (b as { probe_lot_number?: string | null }).probe_lot_number ??
              null,
          ),
          blockMinutes: lastTreatmentBlocks.map(
            (b) => b.minutes_performed ?? null,
          ),
          blockReactionNotes: lastTreatmentBlocks.map(
            (b) => b.reaction_notes ?? null,
          ),
        }
      : null,
    watchPlan: preClientWatchPlan,
    watchPlanStartedAt: preClientWatchPlanAt,
    intelligence: treatmentIntelligence,
    client: {
      dateOfBirth: client.date_of_birth,
      phone: client.phone,
      address: client.address,
    },
    clinicalUnavailable: clinicalHistoryUnavailable || intelligenceUnavailable,
  });

  domain.end();

  requireLoadedForTab(activeTab, {
    overview: {
      overviewOnlyReads: isOverview,
      pinnedNotes: needsPinnedNotes,
      intake: needsIntake,
      consent: needsConsent,
      lastTreatment: needsLastTreatment,
    },
    sessions: {
      sessionsData: needsSessionsData,
      lastTreatment: needsLastTreatment,
    },
    messages: {
      portalMessages: needsPortalMessages,
      portalMessageReplies: needsPortalMessageReplies,
      intake: needsIntake,
      consent: needsConsent,
    },
    health: { intake: needsIntake },
    notes: {
      personalNotes: needsPersonalNotes,
      pinnedNotes: needsPinnedNotes,
      treatmentPlans: needsTreatmentPlans,
      consultationNotes: needsConsultationNotes,
    },
    billing: { cardOnFile: needsCard, consent: needsConsent },
  });

  const pinnedNotesCard = (
    <ClientPinnedNotesCard
      clientId={client.id}
      viewer={{ isOwner: practitioner.role === "owner", practitionerId: practitioner.id }}
      notes={pinnedNotes}
      addAction={addClientPinnedNoteAction}
      editAction={editClientPinnedNoteAction}
      removeAction={removeClientPinnedNoteAction}
    />
  );

  const consentSummary = summarizeConsent(
    consentTemplatesUnavailable ? [] : consentTemplatesAll.filter((t) => t.status === "active"),
    new Map(consentLatestSignatures.map((sig) => [sig.template_id, sig] as const)),
  );
  const fitzpatrickConfirmed = fitzpatrickLabel(client.fitzpatrick_type);
  const fitzpatrickSelfReported = selfReportedFitzpatrick
    ? `Type ${selfReportedFitzpatrick.type}, score ${selfReportedFitzpatrick.score}/40`
    : "Not completed";
  const lastChartedDetail = lastTreatment
    ? [lastTreatmentSummary?.areas.map((a) => a.name).join(", "), lastTreatment.modality === "laser" ? "Laser" : "Electrolysis"]
        .filter(Boolean)
        .join(" · ")
    : null;
  const firstTreated = treatmentIntelligence.overall.firstTreated;
  const fitzpatrickFields = (
    <div>
      <dl className="flex flex-col gap-2.5">
        <ProfileKeyValue label="Fitzpatrick · confirmed">{fitzpatrickConfirmed}</ProfileKeyValue>
        <ProfileKeyValue label="Self-reported intake">{fitzpatrickSelfReported}</ProfileKeyValue>
      </dl>
      {selfReportedFitzpatrick && (
        <p className="mt-2 text-[11px] text-fg-muted">
          Self-reported intake estimate. Not a clinical assessment; the
          practitioner-confirmed value is the canonical record.
        </p>
      )}
    </div>
  );

  return (
    <div className="flex flex-col">
      <section data-testid="client-profile-header">
        <Link
          href={directoryReturnTo ?? "/clients"}
          className={cx("inline-flex min-h-[44px] min-w-[44px] items-center gap-1.5 text-xs text-fg-muted", TEXT_LINK_FEEDBACK)}
        >
          ← Clients
        </Link>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-x-4 gap-y-3 lg:items-center">
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden
              data-testid="client-profile-avatar"
              className="flex size-[46px] shrink-0 items-center justify-center rounded-full border border-line bg-surface-sunken text-base font-semibold text-fg-muted md:size-[52px] md:text-[19px]"
            >
              {clientAvatarInitials(clientDisplay)}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="min-w-0 [overflow-wrap:anywhere] text-[25px] font-semibold leading-tight tracking-[-0.04em] md:text-[29px]">
                  {clientDisplay}
                </h1>
                {client.archived_at && (
                  <StatusPill>Archived</StatusPill>
                )}
              </div>
              <p data-testid="client-profile-subline" className="mt-0.5 text-xs text-fg-muted">
                {client.pronouns && <span>{client.pronouns} · </span>}
                {client.archived_at ? "Archived client" : "Client profile"}
                {firstTreated && (
                  <span> · First treated {formatStudioDate(firstTreated, studio.timezone)}</span>
                )}
              </p>
              {isOwner && sessionsWithPrice > 0 && (
                <p className="mt-0.5 text-xs text-fg-muted">
                  <span className="font-medium text-fg">
                    {formatPrice(lifetimeCents)}
                  </span>{" "}
                  over {sessionsWithPrice}{" "}
                  {sessionsWithPrice === 1 ? "session" : "sessions"}
                </p>
              )}
            </div>
          </div>
          <div
            data-testid="client-profile-actions"
            className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:justify-end has-[>[data-booking]>div]:basis-full"
          >
            <PendingLink
              href={`/clients/${client.id}/sessions/new`}
              pendingLabel="Opening new session…"
              className={buttonClasses({ variant: "primary" })}
            >
              + Log session
            </PendingLink>
            <div data-booking className="has-[>div]:order-last has-[>div]:col-span-2 has-[>div]:basis-full [&>button]:w-full sm:[&>button]:w-auto">
              <BookAppointment
                clientId={client.id}
                initiallyOpen={autoOpenBooking}
                services={services}
                defaultDate={today}
                timezone={studio.timezone}
                isOwner={practitioner.role === "owner"}
                practitionerCapacityEnabled={studio.practitioner_capacity_enabled === true}
                currentPractitionerId={practitioner.id}
                currentPractitionerName={practitioner.display_name}
              />
            </div>
            {isOwner && (
              <PendingLink
                href={`/financials/statements/${encodeURIComponent(client.id)}?view=history`}
                pendingLabel="Opening the statement…"
                className={buttonClasses({ variant: "secondary" })}
              >
                View statement
              </PendingLink>
            )}
            <PendingLink
              href={`/clients/${client.id}/edit`}
              pendingLabel="Opening the client editor…"
              aria-label="Edit client"
              title="Edit client"
              className={buttonClasses({ variant: "secondary", className: "min-w-[44px] px-0" })}
            >
              <PencilIcon />
            </PendingLink>
          </div>
        </div>
        <p className="mt-3 text-[11px] leading-snug text-fg-muted md:text-xs">
          Log session is for walk-ins. For booked appointments, chart from the
          appointment row in Sessions.
        </p>
      </section>

      <div className="mt-4 md:mt-[18px]">
        <VisitSummary
          clientId={client.id}
          lastVisit={pickLastVisit({
            sessions: sessions.map((x) => ({ id: x.id, started_at: x.started_at, record_status: x.record_status })),
            appointments: overviewVisitAppointments,
            nowMs: visitNowMs,
          })}
          lastChartedAt={lastTreatment?.started_at ?? null}
          lastChartedSessionId={lastTreatment?.id ?? null}
          lastChartedDetail={lastChartedDetail}
          lastChartedUnavailable={clinicalHistoryUnavailable}
          chartedSessions={treatmentIntelligence.overall.chartedSessions}
          chartedSessionsUnavailable={intelligenceUnavailable}
          next={pickNextAppointment({ appointments: overviewVisitAppointments, nowMs: visitNowMs })}
          timezone={studio.timezone}
          timeFormat={resolveTimeFormat(studio)}
        />
      </div>

      <div aria-hidden="true" className="h-[15px] md:h-5" />
      <ProfileTabBar active={activeTab} tabs={profileTabsFor({ isOwner })} />

      <div data-testid="profile-tab-content" className="mt-[17px] flex min-w-0 flex-col gap-5 md:mt-[23px]">

      {activeTab === "overview" && (
        <div data-testid="profile-overview-grid" className="grid gap-[15px] lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] lg:items-start lg:gap-[22px]">
          <div data-testid="profile-memory-row" className="grid gap-2.5 md:grid-cols-2 md:gap-3.5 lg:col-span-2">
            {pinnedNotesCard}
            <RememberToday briefing={beforeToday} timeZone={studio.timezone} />
          </div>

          <div className="flex min-w-0 flex-col gap-3.5 md:gap-[18px]">
            <LastVisitCard
              timeZone={studio.timezone}
              clientId={client.id}
              sessionId={lastTreatment?.id ?? null}
              startedAt={lastTreatment?.started_at ?? null}
              modality={lastTreatment?.modality ?? null}
              performerName={lastTreatmentPerformer}
              aftercareExplainedAt={lastTreatmentAftercareAt}
              totalMinutes={lastTreatmentTotalMinutes}
              isLatestSession={lastTreatment?.id === newestSession?.id}
              probeLot={lastTreatmentProbeLots.length > 0 ? lastTreatmentProbeLots.join(", ") : null}
              summary={lastTreatmentSummary}
              unavailable={clinicalHistoryUnavailable}
              showForToday={false}
            />

            <TreatmentIntelligenceCard
              intelligence={treatmentIntelligence}
              unavailable={intelligenceUnavailable}
              timeZone={studio.timezone}
            />

            <ImportedTreatmentMemoryPanel importedMemory={importedMemory} />
          </div>

          <aside aria-label="Supporting client information" className="flex min-w-0 flex-col gap-3.5 md:gap-[18px]">
            {client.allergies && (
              <ClinicalCautionBox text={client.allergies} />
            )}

            <NeedsAttention
              briefing={beforeToday}
              editHref={`/clients/${client.id}/edit`}
              reviewHref={lastTreatment ? `/clients/${client.id}/sessions/${lastTreatment.id}` : null}
            />

            <ClientInformationPanel
              clientId={client.id}
              email={client.email}
              phone={client.phone}
              address={client.address}
              pronouns={client.pronouns}
              birthday={
                <ClientBirthdayCard
                  variant="row"
                  dateOfBirth={client.date_of_birth}
                  studioToday={parseStudioToday(today)}
                  accentColor={studio.birthday_reminder_color}
                />
              }
              emergencyContactName={client.emergency_contact_name}
              emergencyContactPhone={client.emergency_contact_phone}
            />

            <HealthFormsSummary
              clientId={client.id}
              intakeStatus={intake ? intake.status : "none"}
              fitzpatrickConfirmed={fitzpatrickConfirmed}
              fitzpatrickSelfReported={fitzpatrickSelfReported}
              consent={consentSummary}
              consentUnavailable={consentTemplatesUnavailable}
            />

            {clinicalNotesSummary && (
              <ClinicalNotesSummary
                clientId={client.id}
                consultation={clinicalNotesSummary.consultation}
                skinHair={clinicalNotesSummary.skin_hair_analysis}
                footer={
                  <PendingLink
                    href={`/clients/${client.id}?tab=notes`}
                    pendingLabel="Opening consultation…"
                    className={buttonClasses({ variant: "secondary", size: "sm", className: "w-full" })}
                  >
                    Add skin &amp; hair analysis
                  </PendingLink>
                }
              />
            )}

            {client.skin_notes && (
              <ProfilePanel side title="Legacy skin notes">
                <p className="whitespace-pre-wrap text-[13px] text-fg">{client.skin_notes}</p>
                <p className="mt-2 text-xs text-fg-muted">
                  Historical profile text, kept for reference. It has no author
                  or date. Use <strong>Add skin &amp; hair analysis</strong>{" "}
                  above, or open the Consultation tab, to record new
                  observations in the append-only clinical record.
                </p>
              </ProfilePanel>
            )}
          </aside>
        </div>
      )}

      {activeTab === "messages" && (
        <>

          <PortalAccessCard
            clientId={client.id}
            portalLoginUrl={portalLoginUrl}
            clientHasEmail={!!client.email && client.email.length > 0}
            lastLinkSentAt={portalAccess.lastLinkSentAt}
            lastSeenAt={portalAccess.lastSeenAt}
            pendingTasks={portalPendingTasks}
            recentEvents={portalAccessEvents}
            portalEnabled={clientSelfServicePolicyFromStudio(studio).portal}
          />

          <PortalMessagesCard
            clientId={client.id}
            clientName={clientDisplay}
            clientHasEmail={!!client.email && client.email.length > 0}
            clientIsArchived={client.archived_at != null}
            messages={portalMessages}
            replies={portalMessageReplies}
            createAction={createPortalMessageAction}
            archiveAction={archivePortalMessageAction}
            markReplySeenAction={markPortalReplySeenAction}
            practitionerNames={practitionerNames}
            portalEnabled={clientSelfServicePolicyFromStudio(studio).portal}
          />
        </>
      )}

      {activeTab === "billing" && isOwner && (
        <>
          {(() => {
            const cardAuthTemplate = consentTemplatesAll.find(
              (t) =>
                t.is_live === true &&
                t.status === "active" &&
                t.form_type === "card_authorization",
            );
            const cardAuthorizationTemplateExists = cardAuthTemplate != null;
            const matchingSignature = cardAuthTemplate
              ? consentLatestSignatures.find(
                  (s) => s.template_id === cardAuthTemplate.id,
                )
              : null;
            const cardAuthorizationSigned = matchingSignature != null;
            const cardAuthorizationOutOfDate =
              cardAuthTemplate != null &&
              matchingSignature != null &&
              matchingSignature.template_version !== cardAuthTemplate.version;
            const authorizationSignedAt = matchingSignature
              ? matchingSignature.signed_at
              : null;
            return (
              <PaymentMethodCard
                clientName={clientDisplay}
                activeCard={activeCard}
                authorizationSignedAt={authorizationSignedAt}
                cardAuthorizationTemplateExists={
                  cardAuthorizationTemplateExists
                }
                cardAuthorizationSigned={cardAuthorizationSigned}
                cardAuthorizationOutOfDate={cardAuthorizationOutOfDate}
                cardSetupBlockedByEnvironment={!cardSetupKeyOk}
              />
            );
          })()}

          {isOwner && (
          <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
            <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
              Pricing
            </h2>
            {pricing.length === 0 ? (
              <p className="text-sm text-neutral-500">
                No custom pricing. Studio defaults apply.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-neutral-200 dark:divide-neutral-800">
                {pricing.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-start justify-between gap-3 py-2 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="font-medium">{p.service_name}</span>
                        <span className="tabular-nums">
                          {formatPrice(p.price_cents)}
                        </span>
                      </div>
                      {p.notes && (
                        <div className="text-xs text-neutral-500">{p.notes}</div>
                      )}
                    </div>
                    {practitioner.role === "owner" && (
                      <form action={deleteClientPricingAction}>
                        <input type="hidden" name="id" value={p.id} />
                        <input type="hidden" name="client_id" value={client.id} />
                        <PendingButton
                          variant="secondary"
                          size="sm"
                          aria-label={`Delete ${p.service_name} pricing`}
                        >
                          ✕
                        </PendingButton>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {practitioner.role === "owner" && (
              <div className="border-t border-neutral-200 pt-3 dark:border-neutral-800">
                <AddPricingForm
                  clientId={client.id}
                  action={addClientPricingAction}
                />
              </div>
            )}
          </section>
          )}
        </>
      )}

      {activeTab === "photos" && (
        <section className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
          <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
            Photos
          </h2>
          <p className="text-sm text-neutral-500">
            Before and after photos for this client&apos;s sessions.
          </p>
          <PendingLink
            href={`/clients/${client.id}/images`}
            pendingLabel="Opening treatment photos…"
            className={buttonClasses({ variant: "secondary", className: "w-fit" })}
          >
            Open treatment photos
          </PendingLink>
        </section>
      )}

      {activeTab === "health" && (
        <>
        <section className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
              Health intake
            </h2>
            {intake?.status === "reviewed" && (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Reviewed
              </span>
            )}
            {intake?.status === "submitted" && (
              <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800 dark:bg-blue-950 dark:text-blue-200">
                Awaiting review
              </span>
            )}
          </div>
          {!intake && (
            <div className="mt-2 flex flex-col gap-3">
              <p className="text-sm text-neutral-500">
                No intake on file for this client. A link is sent automatically
                with each booking confirmation.
              </p>
              <StartAssistedIntakeButton clientId={client.id} />
            </div>
          )}
          {intake?.status === "in_progress" && (
            <div className="mt-2 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-neutral-600">
                  Intake started <FormattedDateTime iso={intake.started_at} />,
                  not yet submitted.
                </p>
                <PendingLink
                  href={`/clients/${client.id}/intake`}
                  pendingLabel="Opening intake…"
                  className={cx("inline-flex items-center min-h-[44px] min-w-[44px] text-sm font-medium text-neutral-700", TEXT_LINK_FEEDBACK)}
                >
                  View intake
                </PendingLink>
              </div>
              <IntakeResendCard
                clientId={client.id}
                intakeId={intake.id}
                clientHasEmail={!!client.email}
                linkMaybeExpired={
                  Date.now() - new Date(intake.started_at).getTime() >
                  INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000
                }
                status={computeIntakeLinkStatus(intake, Date.now())}
              />
            </div>
          )}
          {intake?.status === "submitted" && intake.submitted_at && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-neutral-600">
                Submitted <FormattedDateTime iso={intake.submitted_at} />
              </p>
              <PendingLink
                href={`/clients/${client.id}/intake`}
                pendingLabel="Opening intake…"
                className={cx("inline-flex items-center min-h-[44px] min-w-[44px] text-sm font-medium text-neutral-700", TEXT_LINK_FEEDBACK)}
              >
                View intake
              </PendingLink>
            </div>
          )}
          {intake?.status === "reviewed" && intake.reviewed_at && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-neutral-600">
                Reviewed <FormattedDateTime iso={intake.reviewed_at} />
              </p>
              <PendingLink
                href={`/clients/${client.id}/intake`}
                pendingLabel="Opening intake…"
                className={cx("inline-flex items-center min-h-[44px] min-w-[44px] text-sm font-medium text-neutral-700", TEXT_LINK_FEEDBACK)}
              >
                View intake
              </PendingLink>
            </div>
          )}
        </section>
        <ConsentSignaturesCard
          clientName={clientDisplay}
          activeTemplates={consentTemplatesAll
            .filter((t) => t.status === "active")
            .map((t) => ({
              id: t.id,
              title: t.title,
              form_type: t.form_type,
              version: t.version,
            }))}
          latestSignatures={consentLatestSignatures}
          unavailable={consentTemplatesUnavailable}
        />
        </>
      )}

      {activeTab === "sessions" && (
        <>
          <TreatmentTimeCard
            clientId={client.id}
            totals={treatmentTotals}
            breakdown={treatmentByArea}
            goal={treatmentGoal}
            upsertGoalAction={upsertTreatmentGoalAction}
          />

          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-medium">Last treatment</h2>
            {clinicalHistoryUnavailable ? (
              <ClinicalUnavailableNotice testId="sessions-last-treatment-unavailable" />
            ) : lastTreatment ||
              (preClientWatchPlan &&
                hasFromLastVisitContent(preClientWatchPlan)) ? (
              <div className="rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
                {lastTreatment ? (
                  <>
                    <div className="flex flex-wrap items-baseline justify-between gap-3">
                      <div>
                        <div className="text-sm font-medium">
                          <FormattedDateTime iso={lastTreatment.started_at} />
                        </div>
                        <div className="text-xs text-neutral-500">
                          {lastTreatment.modality}
                          {lastTreatmentPerformer && ` · ${lastTreatmentPerformer}`}
                          {isOwner && lastTreatment.price_paid_cents != null &&
                            ` · Session price ${formatPrice(lastTreatment.price_paid_cents)}`}
                        </div>
                        {lastTreatment.id !== newestSession?.id && (
                          <p className="mt-1 text-xs text-neutral-500">
                            Most recent charted treatment. A newer session has no
                            treatment details yet.
                          </p>
                        )}
                      </div>
                      <PendingLink
                        href={`/clients/${client.id}/sessions/${lastTreatment.id}`}
                        pendingLabel="Opening session…"
                        className={cx("inline-flex items-center min-h-[44px] min-w-[44px] text-xs font-medium text-neutral-700", TEXT_LINK_FEEDBACK)}
                      >
                        Open session
                      </PendingLink>
                    </div>
                    {lastTreatmentSummary &&
                    lastTreatmentSummary.areas.length > 0 ? (
                      <div className="mt-3">
                        <AreaSummaries summary={lastTreatmentSummary} />
                      </div>
                    ) : (
                      <LastSessionEntries
                        modality={lastTreatment.modality}
                        electrolysisEntries={lastTreatment.electrolysis_entries}
                        laserEntries={lastTreatment.laser_entries}
                      />
                    )}
                  </>
                ) : (
                  <p className="text-sm text-neutral-500">No charted treatments yet.</p>
                )}
                {preClientWatchPlan &&
                  hasFromLastVisitContent(preClientWatchPlan) && (
                    <div className="-mx-5 -mb-5 mt-4">
                      <FromLastVisitForToday
                        summary={preClientWatchPlan}
                        attached
                      />
                    </div>
                  )}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-neutral-300 bg-neutral-50 px-5 py-8 text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900">
                No charted treatments yet.
              </div>
            )}
          </section>

          <ClientAppointmentTimeline
            clientId={client.id}
            rows={appointmentTimeline}
          />

          {(() => {
            const walkIns = sessions.filter(
              (sess) => !!sess && sess.appointment_id == null,
            );
            if (walkIns.length === 0) return null;
            return (
              <details className="flex flex-col gap-3">
                <summary className="cursor-pointer [&::-webkit-details-marker]:hidden">
                  <h2 className="inline text-lg font-medium">
                    <span className="mr-1 text-sm text-neutral-400">▸</span>
                    Sessions without an appointment
                    <span className="ml-2 text-sm font-normal text-neutral-500">
                      ({walkIns.length})
                    </span>
                  </h2>
                </summary>
                <div className="mt-3">
                  <SessionTimeline
                    clientId={client.id}
                    sessions={walkIns}
                    practitioners={attributionRoster}
                  />
                </div>
              </details>
            );
          })()}
        </>
      )}

      {activeTab === "notes" && (
        <>
          <div data-testid="profile-notes-header" className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[22px] font-semibold tracking-tight text-fg">Notes</h2>
              <p className="mt-1 text-[13px] text-fg-muted">Treatment memory, consultation and planning — together.</p>
            </div>
            {clinicalNoteSections && (
              <PendingLink
                href={`/clients/${client.id}?tab=notes&note=consultation#clinical-notes-consultation`}
                pendingLabel="Opening a consultation note…"
                className={buttonClasses({ variant: "primary", size: "md" })}
              >
                + Add consultation note
              </PendingLink>
            )}
          </div>

          <div data-testid="profile-memory-row" className="grid gap-2.5 md:grid-cols-2 md:gap-3.5">
            {pinnedNotesCard}
            <RememberToday briefing={beforeToday} timeZone={studio.timezone} />
          </div>

          <div data-testid="profile-notes-grid" className="grid gap-[15px] lg:grid-cols-[minmax(0,1.7fr)_minmax(270px,1fr)] lg:items-start lg:gap-5">
            <div className="flex min-w-0 flex-col gap-4">
              <ClientPersonalNotesEditor
                key={client.id}
                clientId={client.id}
                initial={{
                  personal_notes: personalNotes?.personal_notes ?? "",
                  private_warnings: personalNotes?.private_warnings ?? "",
                }}
                action={updateClientPersonalNotesAction}
              />

              {clinicalNoteSections && (
                <ClinicalNotesSection
                  clientId={client.id}
                  variant="full"
                  sections={clinicalNoteSections.filter((section) => section.kind !== "skin_hair_analysis")}
                  addAction={addClinicalNoteAction}
                  reviseAction={reviseClinicalNoteAction}
                  drafts={noteDrafts}
                  draftsUnavailable={draftsUnavailable}
                  draftActions={noteDraftsEnabledFor(studio.id) && !draftsUnavailable ? { scope: draftScope(practitioner.id, studio.id), save: saveNoteDraftAction, discard: discardNoteDraftAction } : undefined}
                  autoOpenAdd={sp.note === "consultation" ? "consultation" : undefined}
                />
              )}

              <TreatmentPlansCard
                clientId={client.id}
                plans={treatmentPlans}
                createAction={createTreatmentPlanAction}
                closeAction={closeTreatmentPlanAction}
                updateNotesAction={updateTreatmentPlanNotesAction}
                createStageAction={createTreatmentPlanStageAction}
                updateStageAction={updateTreatmentPlanStageAction}
                deleteStageAction={deleteTreatmentPlanStageAction}
                practitionerNames={practitionerNames}
                timeZone={studio.timezone}
                autoOpenCreate={autoOpenCreatePlan}
                returnTo={planReturnTo}
              />
            </div>

            <aside aria-label="Clinical cautions, skin analysis and budget" className="flex min-w-0 flex-col gap-4">
              <ProfilePanel
                side
                testId="notes-clinical-cautions"
                title="Clinical cautions"
                description="Separate from private warnings"
                action={
                  <PendingLink href={`/clients/${client.id}/edit`} pendingLabel="Opening the client editor…" className={PROFILE_TEXT_ACTION}>
                    Edit
                  </PendingLink>
                }
              >
                {client.allergies ? (
                  <ClinicalCautionBox text={client.allergies} bare />
                ) : (
                  <p className="text-[13px] text-fg-muted">No caution recorded.</p>
                )}
              </ProfilePanel>

              {clinicalNoteSections?.some((section) => section.kind === "skin_hair_analysis") ? (
                <div data-testid="notes-skin-hair">
                  <ClinicalNotesSection
                    clientId={client.id}
                    variant="full"
                    sections={clinicalNoteSections.filter((section) => section.kind === "skin_hair_analysis")}
                    addAction={addClinicalNoteAction}
                    reviseAction={reviseClinicalNoteAction}
                    drafts={noteDrafts}
                    draftActions={noteDraftsEnabledFor(studio.id) && !draftsUnavailable ? { scope: draftScope(practitioner.id, studio.id), save: saveNoteDraftAction, discard: discardNoteDraftAction } : undefined}
                    lead={{ skin_hair_analysis: fitzpatrickFields }}
                  />
                </div>
              ) : (
                <ProfilePanel side testId="notes-skin-hair" title="Skin & hair analysis" description="Dated practitioner assessment">
                  {fitzpatrickFields}
                </ProfilePanel>
              )}

              {budgetContext &&
                (budgetContext.status === "available" ||
                  budgetContext.status === "empty") && (
                  <ClientBudgetCard
                    clientId={client.id}
                    initial={{
                      budgetLevel:
                        budgetContext.status === "available"
                          ? budgetContext.budgetLevel
                          : null,
                      budgetNotes:
                        budgetContext.status === "available"
                          ? budgetContext.budgetNotes
                          : "",
                    }}
                    action={updateClientBudgetContextAction}
                    draft={noteDrafts.find((d) => d.key.kind === "budget") ?? null}
                    draftsUnavailable={draftsUnavailable}
                    draftActions={noteDraftsEnabledFor(studio.id) && !draftsUnavailable ? { scope: draftScope(practitioner.id, studio.id), save: saveNoteDraftAction, discard: discardNoteDraftAction } : undefined}
                  />
                )}

              {budgetContext?.status === "unavailable" && (
                  <ClientBudgetCardUnavailable draft={noteDrafts.find((d) => d.key.kind === "budget") ?? null} />
                )}
            </aside>
          </div>

          <div data-testid="profile-notes-footer" className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-fg-muted">
            <span>Clinical note history and treatment plans stay in Notes.</span>
            <PendingLink href={`/clients/${client.id}/clinical-notes/print`} pendingLabel="Opening the printable notes…" className={PROFILE_TEXT_ACTION}>
              Print / export
            </PendingLink>
          </div>
        </>
      )}
      </div>
    </div>
  );
}

function ClinicalCautionBox({ text, bare = false }: { text: string; bare?: boolean }) {
  return (
    <section
      data-testid="profile-clinical-caution"
      className={bare
        ? "rounded-md border border-rose-300 bg-rose-50 px-3 py-2.5 dark:border-rose-700 dark:bg-rose-950/30"
        : "rounded-lg border border-rose-300 bg-rose-50 p-4 dark:border-rose-700 dark:bg-rose-950/30"}
    >
      <h2 className="text-[13px] font-semibold text-rose-800 dark:text-rose-300">Clinical caution · Allergies</h2>
      <p className="mt-1.5 whitespace-pre-wrap text-sm text-rose-900 dark:text-rose-100">{text}</p>
    </section>
  );
}

function LastSessionEntries({
  modality,
  electrolysisEntries,
  laserEntries,
}: {
  modality: "electrolysis" | "laser";
  electrolysisEntries: import("@/lib/types/database").ElectrolysisEntry[];
  laserEntries: import("@/lib/types/database").LaserEntry[];
}) {
  if (modality === "electrolysis") {
    if (electrolysisEntries.length === 0) {
      return null;
    }
    const sorted = [...electrolysisEntries].sort(
      (a, b) =>
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
    return (
      <ul className="mt-4 flex flex-col gap-2">
        {sorted.map((e) => (
          <li key={e.id}>
            <ElectrolysisEntryRow entry={e} />
          </li>
        ))}
      </ul>
    );
  }
  if (laserEntries.length === 0) {
    return null;
  }
  const sorted = [...laserEntries].sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  return (
    <ul className="mt-4 flex flex-col gap-2">
      {sorted.map((e) => (
        <li key={e.id}>
          <LaserEntryRow entry={e} />
        </li>
      ))}
    </ul>
  );
}

function PencilIcon() {
  return (
    <svg aria-hidden viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="size-4">
      <path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" />
    </svg>
  );
}
