import type { ReceiptPeriodParams } from "@/lib/billing/receipt-period";
import { renderOwnerReceipts } from "@/components/payment/owner-card-receipts";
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
import { TreatmentIntelligenceCard } from "@/components/treatment-intelligence-card";
import { LastVisitCard } from "@/components/last-visit-card";
import { ClinicalCautionBox } from "@/components/clinical-caution-box";
import { ImportedTreatmentMemoryPanel, RememberToday } from "@/components/before-today-card";
import { buildBeforeToday } from "@/lib/sessions/before-today";
import { getImportedTreatmentMemoriesForClient } from "@/lib/imported-treatment-memory";
import { attachStructuredAreas } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { renderClientPortalChanges } from "./_profile/ClientPortalChanges";

const BEFORE_TODAY_IMPORTED_CAP = 5;
import {
  buildTreatmentIntelligence,
  withMachineSetups,
  type IntelligenceBlockInput,
} from "@/lib/sessions/treatment-intelligence";
import {
  getAppointmentsForClientProfile,
  getClientById,
  requirePractitionerWithStudio,
  sessionPerformerName,
} from "@/lib/supabase/queries";
import { otherStudioRecordOrNotFound } from "@/components/other-studio-record-notice";
import { FITZPATRICK_TYPES } from "@/lib/constants";
import { ClientPinnedNotesCard } from "@/components/client-pinned-notes-card";
import { TreatmentPlansCard } from "@/components/treatment-plans-card";
import { getActiveServices } from "@/lib/booking/queries";
import { resolveTimeFormat, todayInTz } from "@/lib/booking/tz";
import { formatStudioDate } from "@/lib/clients/last-visit";
import {
  getLatestIntakeForClient,
  getLatestSubmittedOrReviewedIntakeForClient,
} from "@/lib/intake/queries";
import { computeFitzpatrickEstimate } from "@/lib/intake/fitzpatrick";
import { questionnaireForRow } from "@/lib/intake/questionnaire";
import {
  getPortalAccessSummary,
  getRecentPortalAccessEvents,
} from "@/lib/portal/queries";
import { computePortalPendingTasks } from "@/lib/portal/pending-tasks";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { getPinnedNotesForClient } from "@/lib/client-pinned-notes/queries";
import { getTreatmentPlansForClient } from "@/lib/treatment-plans/queries";
import { getPortalMessagesForPractitionerView } from "@/lib/portal-messages/queries";
import { getPortalMessageRepliesForPractitionerView } from "@/lib/portal-messages/replies-queries";
import {
  checkConsentTemplatesForStudio,
  getLatestSignaturesForPractitionerView,
} from "@/lib/consent/queries";
import { getActiveCardForStudioClient } from "@/lib/payment-methods/queries";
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
import { upsertTreatmentGoalAction } from "./treatment-time-actions";
import { ProfileTabBar } from "@/components/profile-tab-bar";
import { sanitizeAppointmentReturnTo } from "@/lib/nav/appointment-return";
import { BookAppointment } from "./BookAppointment";
import { ProfilePortalLinkButton } from "./ProfilePortalLinkButton";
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
import { firstVisitMatchFor } from "@/lib/clients/first-visit-match";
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
import { loadClientTextConsentState } from "@/lib/sms/client-consent-state";
import { TextConsentRequestCard } from "./TextConsentRequestCard";
import { getOverviewVisitAppointments } from "@/lib/clients/profile-appointments";
import { pickLastVisit, pickNextAppointment } from "@/lib/clients/profile-visits";
import { VisitSummary } from "./_profile/VisitSummary";
import { ClientInformationPanel } from "./_profile/ClientInformationPanel";
import { HealthFormsSummary } from "./_profile/HealthFormsSummary";
import { BillingTab } from "./_profile/tabs/BillingTab";
import { loadBillingTabView } from "./_profile/tabs/billing-data";
import { insuranceAccess } from "@/lib/insurance/server";
import { InsuranceTab } from "./_profile/tabs/InsuranceTab";
import { PhotosTab } from "./_profile/tabs/PhotosTab";
import { ClientPhotoSettingsLink } from "./images/ClientPhotoSettingsLink";
import { HealthTab } from "./_profile/tabs/HealthTab";
import { MessagesTab } from "./_profile/tabs/MessagesTab";
import { SessionsTab } from "./_profile/tabs/SessionsTab";
import { loadTimelineAttachments, planSessionTimeline } from "./_profile/tabs/session-timeline-data";
import { loadBookingAttribution } from "@/lib/appointments/booking-attribution-load";
import { readMachineSetups } from "@/lib/machines/profile-machine-setups";
import type { MachineDb } from "@/lib/machines/machine-queries";
import { loadPhotosTabData } from "./_profile/tabs/photos-data";
import { ProfileKeyValue, ProfilePanel, PROFILE_TEXT_ACTION } from "@/components/profile-panel";
import { summarizeConsent } from "@/lib/consent/signature-status";
import { canAskClientToSign } from "@/lib/consent/consent-request-email";
import { consentRequestEmailEnabled } from "@/lib/consent/consent-request-gate";
import { NeedsAttention } from "./_profile/NeedsAttention";
import { buttonClasses } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { readClientDeliveryNotice, readOwnerNoticeSender, usNumberSmsNotice } from "@/lib/sms/owner-delivery-notice";
import { SmsDeliveryNotice } from "@/components/sms/SmsDeliveryNotice";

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
  searchParams: Promise<{
    tab?: string;
    create_plan?: string;
    returnTo?: string;
    book?: string;
    note?: string;
    sessions_page?: string | string[];
    photo_session?: string;
  } & ReceiptPeriodParams>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { studio, practitioner } = await timed("client-profile.identity", () =>
    requirePractitionerWithStudio(),
  );
  const viewerCanSeeBilling = canViewClientBilling(practitioner.role);
  const directoryReturnTo = sanitizeDirectoryReturnTo(sp.returnTo);
  const autoOpenBooking = sp.book === "1";
  const resolved = resolveProfileTab(sp.tab, { isOwner: viewerCanSeeBilling, insurance: true });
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
  const firstVisitMatch = firstVisitMatchFor(client);
  const sessionsByRecency = orderByRecency(sessions);
  const newestSession = pickNewestNonVoidSession(sessionsByRecency);
  const today = todayInTz(studio.timezone);

  const isOverview = activeTab === "overview";
  const noticeSenderRead = isOverview ? readOwnerNoticeSender(studio.id, isOwner) : Promise.resolve(null);
  const deliveryNoticeRead =
    isOverview && isOwner
      ? Promise.all([readClientDeliveryNotice({ studioId: studio.id, clientId: client.id, isOwner }), noticeSenderRead]).then(
          ([notice, sender]) => ({ ...notice, sender }),
        )
      : Promise.resolve({ sms: null, emailFailing: false, sender: null });
  const isMessages = activeTab === "messages";
  const needsIntakeStatus = isOverview || isMessages;
  const needsFullIntake = activeTab === "health";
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
    healthIntake,
    intakeSummary,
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
    billingView,
    receipts,
    photosData,
    portalChanges,
    textConsent,
    deliveryNotice,
    insurance,
  ] = await Promise.all([
    needsSessionsData
      ? getAppointmentsForClientProfile(studio.id, client.id)
      : Promise.resolve([] as Awaited<ReturnType<typeof getAppointmentsForClientProfile>>),
    getActiveServices(studio.id, priceReads),
    needsFullIntake
      ? getLatestIntakeForClient(studio.id, client.id)
      : Promise.resolve(null),
    needsIntakeStatus
      ? getLatestIntakeForClient(studio.id, client.id, "status")
      : Promise.resolve(null),
    isMessages
      ? getPortalAccessSummary(studio.id, client.id)
      : Promise.resolve({ lastLinkSentAt: null, lastSeenAt: null }),
    isOverview || activeTab === "notes" || activeTab === "health"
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
    loadBillingTabView({ activeTab, practitioner, studio, clientId: client.id, now: new Date(visitNowMs) }),
    isOwnerBilling
      ? renderOwnerReceipts({
          viewer: practitioner,
          studioId: studio.id,
          clientId: client.id,
          studioTimezone: studio.timezone,
          params: sp,
          filterAction: `/clients/${encodeURIComponent(client.id)}`,
          navigation: { tab: "billing", ...(directoryReturnTo ? { returnTo: directoryReturnTo } : {}) },
        })
      : Promise.resolve(null),
    loadPhotosTabData({ activeTab, studioId: studio.id, clientId: client.id, timeZone: studio.timezone, photoSession: sp.photo_session }),
    isOverview ? renderClientPortalChanges({ studioId: studio.id, clientId: client.id, timeZone: studio.timezone }) : null,
    activeTab === "messages" ? loadClientTextConsentState(studio, client) : Promise.resolve({ state: null }),
    deliveryNoticeRead,
    insuranceAccess(studio.id),
  ]);
  if (activeTab === "insurance" && !insurance.enabled) redirect(`/clients/${id}`);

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

  const intake = intakeSummary ?? healthIntake;
  const portalPendingTasks = computePortalPendingTasks({
    intakeStatus: intake?.status ?? null,
    activeConsentTemplates: consentTemplatesAll.filter((t) => t.form_type !== "treatment_consent" || t.is_live),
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
  const sessionTimeline = needsSessionsData ? planSessionTimeline(sessions, appointmentTimeline, visitNowMs, sp.sessions_page) : null;
  const visibleTimelineSessionIds = new Set(sessionTimeline?.rows.flatMap((row) => row.session?.id ?? []));
  const summarySessionIds = [...new Set([...recentSessions.map((session) => session.id), ...visibleTimelineSessionIds])];
  const timelineAttachmentsTask = sessionTimeline
    ? loadTimelineAttachments({ studioId: studio.id, clientId: client.id, viewerRole: practitioner.role, rows: sessionTimeline.rows })
    : Promise.resolve(null);
  const bookingAttributionTask = sessionTimeline
    ? createClient().then((db) => loadBookingAttribution(db, {
        studioId: studio.id,
        appointmentIds: [
          ...sessionTimeline.rows.flatMap((row) => row.session?.appointment_id ?? row.appointment?.id ?? []),
          ...sessionTimeline.otherAppointments.map((row) => row.id),
        ],
        viewer: { practitionerId: practitioner.id, role: practitioner.role },
      })).catch(() => null)
    : Promise.resolve(null);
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
    machine_profile_id?: string | null;
    machine_mode_key?: string | null;
    studio_machine_id?: string | null;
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
    machine_profile_id?: string | null;
    machine_mode_key?: string | null;
    studio_machine_id?: string | null;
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
      if (isOverview || activeTab === "health") {
        clinicalNotesSummary = await getClinicalNotesSummary(client.id);
      }
    })().catch((err: unknown) => {
      notesSummaryRejected = true;
      notesSummaryThrown = err;
    }),
    (async () => {
      if (needsLastTreatment && summarySessionIds.length > 0) {
        const supabaseForSummary = await createClient();
        const { data: recentBlocks, error: recentBlocksError } = await supabaseForSummary
          .from("session_blocks")
          .select(
            "id, session_id, sort_order, block_name, primary_area, side, custom_area_detail, mode, apilus_modality, energy_level, minutes_performed, machine_frequency, machine_profile_id, machine_mode_key, studio_machine_id, probe_label, probe_lot_number, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, electrolysis_entries(observation_chips, deleted_at)",
          )
          .eq("studio_id", studio.id)
          .in("session_id", summarySessionIds)
          .is("deleted_at", null)
          .order("sort_order", { ascending: true });
        if (recentBlocksError || (recentBlocks?.length ?? 0) >= 1000) {
          logClinicalReadFailure(
            "client_profile_recent_blocks_read_failed",
            studio.id,
            dbErrorCode(recentBlocksError),
            summarySessionIds.length,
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
        summarySessionIds.length,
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

  const blocksBySession = new Map<string, ClinicalSummaryBlock[]>();
  if (summaryBlockRows) {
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

  const visibleTimelineBlockIds = new Set(
    [...visibleTimelineSessionIds].flatMap((id) => (blocksBySession.get(id) ?? []).map((b) => b.id)),
  );
  const [machineSetups, timelineAttachments, bookingAttribution] = await Promise.all([
    readMachineSetups(
      isOverview || needsSessionsData
        ? [
            ...(summaryBlockRows ?? []).filter((b) =>
              isOverview ? b.session_id === lastTreatment?.id : visibleTimelineSessionIds.has(b.session_id),
            ),
            ...(intelBlockRows ?? []).filter((b) =>
              (isOverview || visibleTimelineBlockIds.has(b.id)) &&
              treatmentIntelligence.areas.some((a) => a.latestBlockId === b.id),
            ),
          ]
        : [],
      async () => (await createClient()) as unknown as MachineDb,
    ),
    timelineAttachmentsTask,
    bookingAttributionTask,
  ]);
  if (machineSetups.size > 0) {
    if (lastTreatment) {
      lastTreatmentSummary = buildLastSessionSummary({
        blocks: lastTreatmentBlocks,
        nextSessionNote:
          (lastTreatment as { next_session_note?: string | null })
            .next_session_note ?? null,
        machineSetups,
      });
    }
    treatmentIntelligence = withMachineSetups(treatmentIntelligence, machineSetups);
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
      intake: needsIntakeStatus,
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
      intake: needsIntakeStatus,
      consent: needsConsent,
    },
    photos: { photos: photosData !== null },
    health: {
      intake: needsFullIntake,
      consent: needsConsent,
      submittedIntake: isOverview || activeTab === "notes" || activeTab === "health",
      clinicalNotesSummary: isOverview || activeTab === "health",
    },
    notes: {
      personalNotes: needsPersonalNotes,
      pinnedNotes: needsPinnedNotes,
      treatmentPlans: needsTreatmentPlans,
      consultationNotes: needsConsultationNotes,
    },
    billing: { cardOnFile: needsCard, consent: needsConsent, statement: billingView !== null },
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
              className="flex size-[46px] shrink-0 items-center justify-center rounded-full border border-line bg-surface text-base font-semibold text-fg-muted md:size-[52px] md:text-[19px]"
            >
              {clientAvatarInitials(clientDisplay)}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="min-w-0 [overflow-wrap:anywhere] text-[25px] font-semibold leading-tight tracking-[-0.04em] md:text-[29px]">
                  {clientDisplay}
                </h1>
                {client.archived_at ? (
                  <StatusPill>Archived</StatusPill>
                ) : client.paused_at ? (
                  <StatusPill>Paused</StatusPill>
                ) : null}
              </div>
              <p data-testid="client-profile-subline" className="mt-0.5 text-xs text-fg-muted">
                {client.pronouns && <span>{client.pronouns} · </span>}
                {client.archived_at ? "Archived client" : client.paused_at ? "Paused client" : "Client profile"}
                {firstTreated && (
                  <span> · First treated {formatStudioDate(firstTreated, studio.timezone)}</span>
                )}
              </p>
              {firstVisitMatch && (
                <p data-testid="client-first-visit-match" className="mt-1 text-xs text-fg-muted">
                  {firstVisitMatch.linked
                    ? "This first-visit booking moved to the client who signed in with its email. "
                    : "Possible existing client: this first-visit booking used an email that belongs to another client. The records stay separate until the client confirms it is them. "}
                  <PendingLink
                    href={`/clients/${firstVisitMatch.clientId}`}
                    pendingLabel="Opening the matching client…"
                    className="font-medium text-fg underline"
                  >
                    Open that client
                  </PendingLink>
                </p>
              )}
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
            {practitioner.active && (
              <ProfilePortalLinkButton
                clientId={client.id}
                clientHasEmail={!!client.email?.trim()}
                portalEnabled={clientSelfServicePolicyFromStudio(studio).portal}
              />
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
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3">
          <p className="min-w-0 flex-1 text-[11px] leading-snug text-fg-muted md:text-xs">
            Log session is for walk-ins. For booked appointments, chart from the
            appointment row in Sessions.
          </p>
          <div className="flex flex-wrap items-center gap-x-4">
            {!client.archived_at && (
              <PendingLink
                href={`/clients/${client.id}/edit#client-pause`}
                pendingLabel="Opening client pause settings…"
                className={PROFILE_TEXT_ACTION}
              >
                {client.paused_at ? "Resume client" : "Pause client"}
              </PendingLink>
            )}
            <PendingLink
              href={`/clients/${client.id}/edit#client-archive`}
              pendingLabel="Opening client archive settings…"
              className={PROFILE_TEXT_ACTION}
            >
              {client.archived_at ? "Unarchive client" : "Archive client"}
            </PendingLink>
          </div>
        </div>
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
      <ProfileTabBar active={activeTab} tabs={profileTabsFor({ isOwner, insurance: insurance.enabled })} />

      <div data-testid="profile-tab-content" className="mt-[17px] flex min-w-0 flex-col gap-5 md:mt-[23px]">

      {activeTab === "overview" && (
        <SmsDeliveryNotice failure={deliveryNotice.sms ?? usNumberSmsNotice({ studio, client, isOwner, sender: deliveryNotice.sender })} emailFailing={deliveryNotice.emailFailing} />
      )}

      {activeTab === "overview" && (
        <div data-testid="profile-overview-grid" className={cx("grid gap-[15px] lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] lg:items-start lg:gap-[22px]", client.allergies && "lg:grid-rows-[auto_auto_1fr]")}>
          <div data-testid="profile-memory-row" className="grid gap-2.5 md:grid-cols-2 md:gap-3.5 lg:col-span-2">
            {pinnedNotesCard}
            <RememberToday briefing={beforeToday} timeZone={studio.timezone} />
          </div>

          {client.allergies && (
            <div className="min-w-0 lg:col-start-2">
              <ClinicalCautionBox text={client.allergies} />
            </div>
          )}

          <div className={cx("flex min-w-0 flex-col gap-3.5 md:gap-[18px]", client.allergies && "lg:col-start-1 lg:row-span-2 lg:row-start-2")}>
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

          <aside aria-label="Supporting client information" className={cx("flex min-w-0 flex-col gap-3.5 md:gap-[18px]", client.allergies && "lg:col-start-2")}>
            <NeedsAttention
              briefing={beforeToday}
              editHref={`/clients/${client.id}/edit`}
              reviewHref={lastTreatment ? `/clients/${client.id}/sessions/${lastTreatment.id}` : null}
            />

            <ClientInformationPanel
              clientId={client.id}
              portalChanges={portalChanges}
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
                  above to record new observations in the
                  append-only clinical record.
                </p>
              </ProfilePanel>
            )}
          </aside>
        </div>
      )}

      {activeTab === "messages" && (
        <MessagesTab
          clientId={client.id}
          email={client.email}
          phone={client.phone}
          intakeStatus={intake ? intake.status : "none"}
          textConsentCard={
            <TextConsentRequestCard
              clientId={client.id}
              state={textConsent.state}
              clientHasEmail={!!client.email && client.email.length > 0}
            />
          }
          portalAccess={{
            clientId: client.id,
            portalLoginUrl,
            clientHasEmail: !!client.email && client.email.length > 0,
            lastLinkSentAt: portalAccess.lastLinkSentAt,
            lastSeenAt: portalAccess.lastSeenAt,
            pendingTasks: portalPendingTasks,
            recentEvents: portalAccessEvents,
            portalEnabled: clientSelfServicePolicyFromStudio(studio).portal,
          }}
          portalMessages={{
            clientId: client.id,
            clientName: clientDisplay,
            clientHasEmail: !!client.email && client.email.length > 0,
            clientIsArchived: client.archived_at != null,
            messages: portalMessages,
            replies: portalMessageReplies,
            createAction: createPortalMessageAction,
            archiveAction: archivePortalMessageAction,
            markReplySeenAction: markPortalReplySeenAction,
            practitionerNames,
            portalEnabled: clientSelfServicePolicyFromStudio(studio).portal,
          }}
        />
      )}

      {activeTab === "billing" && isOwner && (
        <BillingTab
          clientId={client.id}
          clientName={clientDisplay}
          billing={billingView}
          receipts={receipts}
          activeCard={activeCard}
          consentTemplates={consentTemplatesAll}
          latestSignatures={consentLatestSignatures}
          cardSetupKeyOk={cardSetupKeyOk}
          pricing={pricing}
          canEditPricing={practitioner.role === "owner"}
          deletePricingAction={deleteClientPricingAction}
          addPricingAction={addClientPricingAction}
        />
      )}

      {activeTab === "insurance" && (
        <InsuranceTab studio={studio} clientId={client.id} access={insurance} names={new Map(Object.entries(practitionerNames))} />
      )}

      {activeTab === "photos" && photosData && (
        <PhotosTab
          key={photosData.sessionScope ?? "all"}
          clientId={client.id}
          data={photosData}
          galleryFallback={<ClientPhotoSettingsLink clientId={client.id} />}
        />
      )}

      {activeTab === "health" && (
        <HealthTab
          clientId={client.id}
          clientName={clientDisplay}
          clientHasEmail={!!client.email}
          timeZone={studio.timezone}
          intake={healthIntake}
          submittedIntake={submittedIntake}
          cautions={client.allergies}
          fitzpatrickConfirmed={fitzpatrickConfirmed}
          fitzpatrickSelfReported={fitzpatrickSelfReported}
          clinicalNotes={clinicalNotesSummary}
          consentTemplates={consentTemplatesAll
            .filter((t) => t.status === "active")
            .map((t) => ({
              id: t.id,
              title: t.title,
              form_type: t.form_type,
              version: t.version,
              is_live: t.is_live,
            }))}
          latestSignatures={consentLatestSignatures}
          consentUnavailable={consentTemplatesUnavailable}
          canAskToSign={consentRequestEmailEnabled() && canAskClientToSign({ role: practitioner.role, active: practitioner.active })}
          nowMs={visitNowMs}
        />
      )}

      {sessionTimeline && (
        <SessionsTab
          clientId={client.id}
          timeZone={studio.timezone}
          timeFormat={resolveTimeFormat(studio)}
          isOwner={isOwner}
          formatPrice={formatPrice}
          treatmentTime={{
            clientId: client.id,
            totals: treatmentTotals,
            breakdown: treatmentByArea,
            goal: treatmentGoal,
            upsertGoalAction: upsertTreatmentGoalAction,
          }}
          clinicalHistoryUnavailable={clinicalHistoryUnavailable}
          preClientWatchPlan={preClientWatchPlan}
          timeline={sessionTimeline}
          attachments={timelineAttachments}
          blocksBySession={blocksBySession}
          machineSetups={machineSetups}
          attributionRoster={attributionRoster}
          bookingAttribution={bookingAttribution}
        />
      )}

      {activeTab === "notes" && (
        <>
          <div data-testid="profile-notes-header" className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[22px] font-semibold tracking-tight text-fg">Notes</h2>
              <p className="mt-1 text-[13px] text-fg-muted">Treatment memory, consultation and planning.</p>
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

function PencilIcon() {
  return (
    <svg aria-hidden viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="size-4">
      <path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" />
    </svg>
  );
}
