import { WAITLIST_ARCHIVED_PATH, WAITLIST_PATH, WAITLIST_RELEASED_PATH, WAITLIST_REPLIES_PATH, WAITLIST_SECTION_PAGE_SIZE as SECTION_PAGE_SIZE } from "@/lib/waitlist/paths";
import { LazyDetails } from "@/components/waitlist/lazy-details";
import { InviteComposer } from "@/components/waitlist/invite-composer";
import { allowanceHeadline } from "@/lib/waitlist/consultation-capacity";
import { DEFAULT_BOOKING_WINDOW_DAYS } from "@/lib/waitlist/b4-invitation-draft";
import { InviteOutcomeBoundary } from "@/components/waitlist/invite-outcome-boundary";
import {
  INVITATION_DELIVERY_COPY,
  type InvitationDeliveryState,
} from "@/lib/waitlist/invite-to-book-contract";
import { WorkspaceQueue } from "@/components/waitlist/workspace-queue";
import { workspaceView } from "@/lib/waitlist/workspace-view";
import { SEARCH_MIN, SEARCH_MAX } from "@/lib/waitlist/entry-search";
import { WaitlistNavLink } from "@/components/waitlist/waitlist-nav-link";
import { isBookableByNewClient } from "@/lib/booking/consultation";
import {
  emptyDraft,
  INVITE_TO_BOOK_STATUSES,
} from "@/lib/waitlist/b4-invitation-draft";
import { admissionCommandAdapter } from "@/lib/waitlist/invite-to-book-adapter";
import { estimateWindowCapacityAction } from "./window-capacity-actions";
import { loadNeedsAttention } from "@/lib/waitlist/needs-attention";
import { loadDeclinedAttention } from "@/lib/waitlist/declined-attention";
import { loadDeclineEmailStatus, loadOutboxCounts } from "@/lib/waitlist/decline-owner-email";
import { declineOwnerEmailActivation } from "@/lib/waitlist/decline-owner-email-gate";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import { readFollowUps } from "@/lib/waitlist/followups-owner";
import { loadLinkableAppointments } from "@/lib/waitlist/followup-linkable";
import { loadReplyContacts } from "@/lib/waitlist/reply-contact";
import { DeclineFollowUpSection } from "@/components/waitlist/decline-follow-up-section";
import { DeclineEmailFailedNotice } from "@/components/waitlist/decline-email-failed-notice";
import {
  getNewClientAdmissionMode,
  invitedBookingRefusalKind,
} from "@/lib/booking/new-client-admission";
import {
  INVITE_ADMISSION_CLOSED_BANNER_COPY,
  INVITE_CLOSED_INVITED_ONLY_COPY,
  INVITE_ADMISSION_UNREADABLE_COPY,
} from "@/lib/waitlist/invite-to-book-contract";
import { countTimesFeedback } from "@/lib/waitlist/times-feedback-owner";
import { waitlistTimesFeedbackEnabled } from "@/lib/waitlist/times-feedback";
import { inviteToBookAction } from "./invite-actions";
import { createClient } from "@/lib/supabase/server";
import {
  AVAILABILITY_PREFERENCE_LABEL,
  isAvailabilityPreference,
  type AvailabilityPreference,
} from "@/lib/waitlist/join-profile";
import {
  joinedAtClaim,
  joinedAtNote,
  mayRenderAsWait,
  originLabel,
  UNKNOWN_JOINED_AT_COPY,
} from "@/lib/waitlist/entry-provenance";
import { EntryAvailability } from "@/components/waitlist/entry-availability";
import { OverInviteLink } from "@/components/waitlist/over-invite-link";
import { WaitlistWorkspaceHeader } from "@/components/waitlist/workspace-header";
import { WaitlistTextsSetting } from "@/components/waitlist/waitlist-texts-setting";
import { WaitlistClientEmailsSetting } from "@/components/waitlist/waitlist-client-emails-setting";
import { waitlistClientEmailsActivated } from "@/lib/waitlist/client-notices";
import { EntrySmsConsent, type SmsConsentView } from "@/components/waitlist/entry-sms-consent";
import { AddToWaitlistPanel } from "@/components/waitlist/add-to-waitlist-panel";
import {
  setWaitlistAvailabilityFormAction,
  addWaitlistEntryFormAction,
  importLegacyWaitlistEntryFormAction,
} from "./profile-actions";
import { recordProspectSmsConsentFormAction } from "./consent-actions";
import { timed } from "@/lib/observability/perf-timing";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { expirySummary, rowExpiry, summaryText } from "@/lib/waitlist/invitation-expiry-display";
import { declinedCount, declinedPageWindow, declinedPeople, declinedSummaryText, DECLINED_PAGE_PARAM, DECLINED_VIEW, latestDeclinePerPerson } from "@/lib/waitlist/decline-visibility";
import { loadDeclinedEntryFacts, loadDeclineRecords, loadEntryQueuePages, loadScopedFollowUps } from "@/lib/waitlist/decline-visibility-read";
import { DeclinedSection } from "@/components/waitlist/declined-section";
import { InvitationBookingSummary } from "@/components/waitlist/invitation-booking-summary";
import { buildInvitationBookingSummary, periodStart, SUMMARY_PERIOD_DAYS } from "@/lib/waitlist/invitation-booking-summary";
import { loadCommandCounts, loadOutcomeCounts } from "@/lib/waitlist/invitation-booking-summary-read";
import { formatLocalDateLabel, localDateString, localLongDate } from "@/lib/booking/tz";
import {
  closeUnbookedWaitlistInvitationAction,
  expireWaitlistInvitationAction,
  releaseWaitlistEntryAction,
  removeWaitlistEntryAction,
  requeueWaitlistEntryAction,
} from "./actions";
import {
  STATUS_LABEL,
  STATUS_MEANING,
  actionAvailability,
  actionHelp,
  actionLabel,
  statusMeaning,
  type AdmissionAction,
  type WaitlistEntryStatus,
} from "@/lib/waitlist/admission-model";
import { OPERATOR_QUEUE_STATUSES } from "@/lib/waitlist/operator-queue-presence";
import { cookies } from "next/headers";
import { LIFECYCLE_NOTICE_COOKIE, lifecycleNoticeCopy } from "@/lib/waitlist/lifecycle-notice";
import { dbErrorCode } from "@/lib/logging/error-class";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { PendingButton } from "@/components/pending-button";
import { buttonClasses } from "@/components/ui/button";
import { DISCLOSURE_CHEVRON, DISCLOSURE_ROW_FEEDBACK, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback-state";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
const EXPIRY_SUMMARY_PAGE = 1000;

const QUEUE_PATH = WAITLIST_PATH;

type StoredAvailability = {
  preference: AvailabilityPreference;
  confirmedAt: string | null;
};

type WaitlistRow = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  joined_at: string;
  status: WaitlistEntryStatus;
  source: string | null;
  joined_at_provenance: string | null;
  sms_consent_at: string | null;
  sms_consent_source: string | null;
  sms_consent_given_on: string | null;
  sms_opted_out_at: string | null;
};

function smsConsentView(row: WaitlistRow, timezone: string): SmsConsentView {
  if (row.sms_opted_out_at) return { kind: "opted_out" };
  if (row.sms_consent_at) {
    const source =
      row.sms_consent_source === "public_form" ||
      row.sms_consent_source === "prospect_link" ||
      row.sms_consent_source === "practitioner"
        ? row.sms_consent_source
        : null;
    if (source !== null) {
      return {
        kind: "consented",
        source,
        recordedOnLabel: formatLocalDateLabel(
          localDateString(new Date(row.sms_consent_at), timezone),
        ),
        agreedOnLabel:
          source === "practitioner" && row.sms_consent_given_on
            ? formatLocalDateLabel(row.sms_consent_given_on)
            : null,
      };
    }
  }
  if (!row.phone) return { kind: "none", recordable: false, reason: "no_phone" };
  if (row.status === "converted" || row.status === "removed") {
    return { kind: "none", recordable: false, reason: "not_active" };
  }
  return { kind: "none", recordable: true };
}

const SECTION_STATUSES = OPERATOR_QUEUE_STATUSES;

const SECTIONS: ReadonlyArray<{ status: WaitlistEntryStatus; heading: string }> =
  SECTION_STATUSES.map((status) => ({ status, heading: STATUS_LABEL[status] }));

const ACTION_FORMS: Partial<
  Record<AdmissionAction, (formData: FormData) => Promise<void>>
> = {
  release: releaseWaitlistEntryAction,
  requeue: requeueWaitlistEntryAction,
  close: closeUnbookedWaitlistInvitationAction,
};

const ATTENTION_CLASS = "rounded-xl bg-warning-surface p-4 text-sm text-warning-fg";

type RowState = { tone: StatusTone; label: string };

function rowState(row: { status: WaitlistEntryStatus }, facts: {
  next: boolean;
  elapsed: boolean | undefined;
  redeemed: boolean | undefined;
  delivery: InvitationDeliveryState | undefined;
  declined: boolean;
}): RowState | null {
  switch (row.status) {
    case "waiting":
      return facts.next ? { tone: "info", label: "Next" } : null;
    case "claimed":
      return { tone: "info", label: "Ready to invite" };
    case "invited":
      if (facts.elapsed === undefined || facts.redeemed === undefined) return null;
      if (facts.redeemed) return { tone: "warning", label: "Needs booking" };
      if (facts.elapsed) return { tone: "warning", label: "Deadline passed" };
      if (facts.delivery === "refused") return { tone: "danger", label: "Email failed" };
      if (facts.delivery === "unknown") return { tone: "warning", label: "Email not confirmed" };
      return { tone: "info", label: "Invited" };
    case "released":
      return { tone: "neutral", label: facts.declined ? "Declined" : "Released" };
    case "expired":
      return { tone: "neutral", label: "Expired" };
    default:
      return null;
  }
}

function daysWaiting(joinedAtIso: string, now: number): number {
  const joined = new Date(joinedAtIso).getTime();
  if (!Number.isFinite(joined)) return 0;
  return Math.max(0, Math.floor((now - joined) / 86_400_000));
}

function ageLabel(days: number): string {
  if (days === 0) return "Today";
  return `${days} day${days === 1 ? "" : "s"}`;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parsePageNumber(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

function sectionHref(status: WaitlistEntryStatus, page = 1): string {
  return page <= 1
    ? `${QUEUE_PATH}?section=${status}`
    : `${QUEUE_PATH}?section=${status}&page=${page}`;
}

const NAV_LINK_CLASS = buttonClasses({ size: "sm" });

export default async function WaitlistSettingsPage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string | string[]; followup?: string | string[]; section?: string | string[]; page?: string | string[]; fu?: string | string[]; view?: string | string[]; dpage?: string | string[] }>;
}) {
  const { practitioner, studio } = await timed("waitlist.identity", () => requirePractitionerWithStudio());

  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can see the new-client waitlist.</OwnerOnlyNotice>;
  }

  const params = (await searchParams) ?? {};
  const requestedSection = firstParam(params.section);
  const focusedStatus =
    SECTIONS.find(({ status }) => status === requestedSection)?.status ?? null;
  const currentView = workspaceView({
    section: focusedStatus ?? undefined,
    tab: firstParam(params.tab),
    view: firstParam(params.view),
    followup: firstParam(params.followup),
    fu: firstParam(params.fu),
  });
  const visibleSections = focusedStatus
    ? SECTIONS.filter(({ status }) => status === focusedStatus)
    : currentView === "history"
      ? SECTIONS.filter(({ status }) => status === "released" || status === "expired")
      : currentView === "responses" ? [] : SECTIONS;
  const pageNumber = focusedStatus ? parsePageNumber(firstParam(params.page)) : 1;
  const lifecycleNotice = lifecycleNoticeCopy((await cookies()).get(LIFECYCLE_NOTICE_COOKIE)?.value);

  const supabase = await createClient();

  const rangeFrom = (pageNumber - 1) * SECTION_PAGE_SIZE;
  const now = Date.now();
  const summaryStart = periodStart(now, SUMMARY_PERIOD_DAYS);
  const declineAnswersOn = waitlistDeclineAnswersEnabled();

  async function readAllowance() {
    const { data: serviceRows, error: servicesError } = await supabase
      .from("services")
      .select("id, name, modality, active")
      .eq("studio_id", studio.id)
      .order("name");
    if (servicesError) {
      console.error(
        JSON.stringify({
          event: "waitlist_composer_services_read_failed",
          studioId: studio.id,
          code: dbErrorCode(servicesError),
          timestamp: new Date().toISOString(),
        }),
      );
    }
    const bookableServices = (
      servicesError
        ? []
        : ((serviceRows ?? []) as Array<{
            id: string;
            name: string;
            modality: string | null;
            active: boolean | null;
          }>)
    )
      .filter((s) =>
        isBookableByNewClient({
          name: s.name,
          modality: s.modality,
          active: s.active === true,
        }),
      )
      .map((s) => ({ id: s.id, name: s.name, modality: s.modality ?? null }));
    const allowanceService = bookableServices[0];
    const allowance = allowanceService
      ? await estimateWindowCapacityAction({
          serviceId: allowanceService.id,
          windowDays: DEFAULT_BOOKING_WINDOW_DAYS,
          allowedWeekdays: null,
        })
      : null;
    return { bookableServices, allowanceService, allowance };
  }

  async function readFollowUpDetails() {
    const followUps = declineAnswersOn ? await readFollowUps(studio.id, practitioner.user_id) : null;
    const openRows = followUps?.kind === "ok" ? followUps.rows : [];
    const [followUpContacts, linkable, outbox] = await Promise.all([
      followUps?.kind === "ok" ? loadReplyContacts(studio.id, [...new Set(followUps.rows.map((r) => r.entryId))]) : null,
      loadLinkableAppointments(supabase, studio.id, openRows, studio.timezone ?? "UTC"),
      loadOutboxCounts(
        studio.id,
        openRows.flatMap((r) => (r.invitationId ? [r.invitationId] : [])),
      ),
    ]);
    return { followUps, followUpContacts, linkable, outbox };
  }

  async function readInviteAdmission() {
    const admissionForInvites = await getNewClientAdmissionMode(studio);
    return { admissionForInvites, invitesBlockedKind: await invitedBookingRefusalKind(admissionForInvites) };
  }

  const [
    sectionReads,
    { bookableServices, allowanceService, allowance },
    attention,
    declined,
    declineEmail,
    { followUps, followUpContacts, linkable, outbox },
    { admissionForInvites, invitesBlockedKind },
    replies,
    openInvitations,
    summaryCommand,
    summaryOutcomes,
    declineRecords,
  ] = await timed("waitlist.domain", () => Promise.all([
    Promise.all(SECTIONS.map(async ({ status }) => {
      const listed = visibleSections.some((section) => section.status === status) || (!focusedStatus && currentView === "responses");
      const from = focusedStatus === status ? rangeFrom : 0;
      const query = supabase
        .from("new_client_waitlist_entries")
        .select(
          "id,name,email,phone,joined_at,status,source,joined_at_provenance,sms_consent_at,sms_consent_source,sms_consent_given_on,sms_opted_out_at",
          { count: "exact", head: !listed },
        )
        .eq("studio_id", studio.id)
        .eq("status", status)
        .order("joined_at", { ascending: true })
        .order("id", { ascending: true });
      const res = await (listed
        ? query.range(from, from + SECTION_PAGE_SIZE - 1)
        : query);
      return { status, res, from };
    })),
    readAllowance(),
    loadNeedsAttention(supabase, studio.id),
    loadDeclinedAttention(supabase, studio.id),
    loadDeclineEmailStatus(studio.id, practitioner.user_id),
    readFollowUpDetails(),
    readInviteAdmission(),
    waitlistTimesFeedbackEnabled()
      ? countTimesFeedback(studio.id, practitioner.user_id)
      : ({ kind: "unknown" } as const),
    supabase
      .from("new_client_waitlist_invitations")
      .select("expires_at", { count: "exact" })
      .eq("studio_id", studio.id)
      .is("redeemed_at", null)
      .is("expired_at", null)
      .is("released_at", null)
      .is("declined_at", null)
      .limit(EXPIRY_SUMMARY_PAGE),
    loadCommandCounts(supabase, studio.id, summaryStart),
    loadOutcomeCounts(supabase, studio.id, summaryStart, new Date(now).toISOString()),
    loadDeclineRecords(supabase, studio.id),
  ]));

  const failed = sectionReads.find(({ res }) => res.error || res.count === null);
  if (failed) {
    console.error(
      JSON.stringify({
        event: "waitlist_queue_load_failed",
        studioId: studio.id,
        code: failed.res.error?.code ?? "missing_exact_count",
        timestamp: new Date().toISOString(),
      }),
    );
    return (
      <ErrorState
        title="The waitlist could not be loaded."
        description="Please refresh; if this continues, contact support rather than assuming the list is empty."
        retry={{ href: QUEUE_PATH }}
      />
    );
  }

  const bySection = new Map<
    WaitlistEntryStatus,
    { rows: WaitlistRow[]; total: number; from: number }
  >();
  for (const { status, res, from } of sectionReads) {
    const sectionRows = (res.data ?? []) as WaitlistRow[];
    bySection.set(status, {
      rows: sectionRows,
      total: res.count ?? sectionRows.length,
      from,
    });
  }
  const rows = SECTIONS.flatMap(({ status }) => bySection.get(status)?.rows ?? []);
  const active = SECTIONS.reduce((n, { status }) => n + (bySection.get(status)?.total ?? 0), 0);
  const viewDeclined = firstParam(params.view) === DECLINED_VIEW;
  const showQueueSections = !viewDeclined && visibleSections.length > 0;
  const queueRows = showQueueSections ? rows : [];
  const cycleIds = queueRows
    .filter((r) => r.status === "invited" || r.status === "released")
    .map((r) => r.id);

  const declinedTotal = declinedCount(declineRecords);
  const allDeclined = declineRecords.kind === "ok" ? latestDeclinePerPerson(declineRecords.rows) : [];
  const declinedWindow = declinedPageWindow(allDeclined.length, firstParam((params as Record<string, string | string[] | undefined>)[DECLINED_PAGE_PARAM]));

  async function readDeclinedView() {
    if (!viewDeclined || declineRecords.kind !== "ok") return null;
    const pageRows = allDeclined.slice(declinedWindow.from, declinedWindow.to);
    const shownIds = pageRows.map((r) => r.entry_id);
    const [facts, contacts] = await Promise.all([
      loadDeclinedEntryFacts(supabase, studio.id, shownIds),
      loadReplyContacts(studio.id, shownIds),
    ]);
    const list = declinedPeople({ kind: "ok", rows: pageRows }, facts);
    const covered = new Set(followUps?.kind === "ok" ? followUps.rows.filter((r) => r.kind === "decline").map((r) => r.invitationId) : []);
    const need = list.map((p) => p.invitationId).filter((id) => !covered.has(id));
    const placed = list.flatMap((p) => {
      const f = facts?.get(p.entryId);
      return f && typeof f.joinedAt === "string" && (SECTION_STATUSES as readonly string[]).includes(f.status)
        ? [{ id: p.entryId, status: f.status, joinedAt: f.joinedAt }]
        : [];
    });
    const [scoped, entryPages] = await Promise.all([
      declineAnswersOn ? loadScopedFollowUps(studio.id, practitioner.user_id, need) : undefined,
      facts !== null ? loadEntryQueuePages(supabase, studio.id, placed, SECTION_PAGE_SIZE) : null,
    ]);
    return { list, factsUnreadable: facts === null, contacts, scoped, entryPages };
  }

  const [preferenceRead, cycleReads, declinedView] = await Promise.all([
    queueRows.length === 0
      ? null
      : supabase
          .from("new_client_waitlist_entry_preferences")
          .select("entry_id,preference,confirmed_at")
          .eq("studio_id", studio.id)
          .in(
            "entry_id",
            queueRows.map((r) => r.id),
          ),
    cycleIds.length === 0
      ? null
      : Promise.all([
          supabase
            .from("new_client_waitlist_invitations")
            .select("entry_id,expires_at,delivery_disposition")
            .eq("studio_id", studio.id)
            .in("entry_id", cycleIds)
            .is("redeemed_at", null)
            .is("expired_at", null)
            .is("released_at", null)
            .is("declined_at", null),
          supabase
            .from("new_client_waitlist_invitations")
            .select("entry_id")
            .eq("studio_id", studio.id)
            .in("entry_id", cycleIds)
            .not("redeemed_at", "is", null),
        ]),
    readDeclinedView(),
  ]);
  const declinedList = declinedView?.list ?? [];
  const declinedFactsUnreadable = declinedView?.factsUnreadable ?? false;
  const declinedContacts = declinedView?.contacts ?? null;
  const declinedScoped = declinedView?.scoped;
  const declinedEntryPages = declinedView?.entryPages ?? null;

  const preferenceByEntry: Map<string, StoredAvailability> | null = (() => {
    if (preferenceRead === null) return new Map();
    if (preferenceRead.error) {
      console.error(
        JSON.stringify({
          event: "waitlist_preferences_load_failed",
          studioId: studio.id,
          code: preferenceRead.error.code ?? "unknown",
          timestamp: new Date().toISOString(),
        }),
      );
      return null;
    }
    const map = new Map<string, StoredAvailability>();
    for (const row of preferenceRead.data ?? []) {
      const entryId = (row as { entry_id?: unknown }).entry_id;
      const preference = (row as { preference?: unknown }).preference;
      const confirmedAt = (row as { confirmed_at?: unknown }).confirmed_at;
      if (typeof entryId !== "string") continue;
      if (!isAvailabilityPreference(preference)) continue;
      map.set(entryId, {
        preference,
        confirmedAt: typeof confirmedAt === "string" ? confirmedAt : null,
      });
    }
    return map;
  })();

  const allowanceText = allowance && allowance.ok ? allowanceHeadline(allowance, allowance.outstandingScope) : null;
  const allowanceAsOf = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: studio.timezone ?? "UTC",
  }).format(new Date());

  const deliveryByEntry = new Map<string, InvitationDeliveryState>();
  const expiryByEntry = new Map<string, string>();
  const fuParam = firstParam(params.fu);
  const followUpNotice = fuParam === "done" || fuParam === "already" || fuParam === "refused" || fuParam === "failed" ? fuParam : null;
  const invitesBlockedByAdmission = invitesBlockedKind !== null;
  const invitesClosedInvitedOnly =
    admissionForInvites.ok && admissionForInvites.mode === "closed" && !invitesBlockedByAdmission;
  const invitesBlockedCopy =
    invitesBlockedKind === "closed"
      ? INVITE_ADMISSION_CLOSED_BANNER_COPY
      : INVITE_ADMISSION_UNREADABLE_COPY;
  let cycleByEntry: Map<string, { elapsed: boolean; redeemed: boolean }> | null = new Map();
  if (cycleReads !== null) {
    const [live, redeemed] = cycleReads;

    if (live.error || redeemed.error) {
      console.error(
        JSON.stringify({
          event: "waitlist_invitation_window_read_failed",
          studioId: studio.id,
          code: (live.error ?? redeemed.error)?.code ?? "unknown",
          timestamp: new Date().toISOString(),
        }),
      );
      cycleByEntry = null;
    } else {
      const redeemedIds = new Set(
        ((redeemed.data ?? []) as Array<{ entry_id: string }>).map((r) => r.entry_id),
      );
      for (const id of cycleIds) {
        cycleByEntry.set(id, { elapsed: false, redeemed: redeemedIds.has(id) });
      }
      for (const inv of (live.data ?? []) as Array<{
        entry_id: string;
        expires_at: string;
        delivery_disposition: string | null;
      }>) {
        if (
          inv.delivery_disposition === "accepted" ||
          inv.delivery_disposition === "refused" ||
          inv.delivery_disposition === "unknown"
        ) {
          deliveryByEntry.set(inv.entry_id, inv.delivery_disposition);
        }
        expiryByEntry.set(inv.entry_id, inv.expires_at);
        const expiresAt = new Date(inv.expires_at).getTime();
        cycleByEntry.set(inv.entry_id, {
          elapsed: Number.isFinite(expiresAt) && expiresAt <= now,
          redeemed: false,
        });
      }
    }
  }

  let studioExpiries: string[] | null = null;
  {
    const all = openInvitations;
    if (all.error || !Array.isArray(all.data) || typeof all.count !== "number" || all.count !== all.data.length) {
      if (all.error) {
        console.error(
          JSON.stringify({
            event: "waitlist_invitation_expiry_summary_read_failed",
            studioId: studio.id,
            code: all.error.code ?? "unknown",
            timestamp: new Date().toISOString(),
          }),
        );
      }
    } else {
      studioExpiries = (all.data as Array<{ expires_at: string }>).map((r) => r.expires_at);
    }
  }
  const expirySummaryLine =
    studioExpiries === null ? null : summaryText(expirySummary(studioExpiries, studio.timezone, now));

  const bookingSummary = buildInvitationBookingSummary({ periodStartIso: summaryStart, command: summaryCommand, outcomes: summaryOutcomes });

  const waitingCount = (bySection.get("waiting")?.total ?? 0) + (bySection.get("claimed")?.total ?? 0);
  const historyCount = (bySection.get("released")?.total ?? 0) + (bySection.get("expired")?.total ?? 0);
  const responseCount = declineAnswersOn
    ? (followUps?.kind === "ok" ? String(followUps.rows.filter((row) => row.status === "open").length) + (followUps.capped ? "+" : "") : null)
    : (replies.kind === "ok" ? String(replies.n) : null);

  return (
    <InviteOutcomeBoundary
      action={inviteToBookAction}
      entryNames={Object.fromEntries(rows.map((r) => [r.id, r.name]))}
    >
      <div className="flex flex-col gap-6">
      {lifecycleNotice && (
        <p
          role="status"
          data-testid="lifecycle-notice"
          data-tone={lifecycleNotice.tone}
          className={cx("rounded-lg px-4 py-3 text-sm", lifecycleNotice.tone === "success" ? "bg-success-surface text-success-fg" : "bg-warning-surface text-warning-fg")}
        >
          {lifecycleNotice.tone === "success" && <SuccessCheck className="mr-2 align-text-bottom" />}
          {lifecycleNotice.text}
          {lifecycleNotice.tone === "refusal" && " Nothing was changed. The list below is up to date."}
        </p>
      )}
      <WaitlistWorkspaceHeader
        settings={
          <div className="flex flex-col gap-3">
            <WaitlistTextsSetting initial={studio.send_waitlist_invitation_sms === true} />
            <WaitlistClientEmailsSetting
              reminder={studio.send_waitlist_invitation_reminder_email === true}
              withdrawn={studio.send_waitlist_withdrawn_email === true}
              active={waitlistClientEmailsActivated()}
            />
          </div>
        }
        addPerson={<AddToWaitlistPanel addAction={addWaitlistEntryFormAction} importAction={importLegacyWaitlistEntryFormAction} />}
      />
      <section
        data-testid="invitation-allowance"
        aria-label="Invitation allowance"
        className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold">Consultation availability</h2>
          <span className="text-xs text-fg-muted">Next {DEFAULT_BOOKING_WINDOW_DAYS} days</span>
        </div>
        {allowance?.ok && allowanceText ? (
          <>
            <div className="flex items-center gap-4">
              <div data-testid="allowance-headline" className="grid min-w-0 flex-1 grid-cols-2 gap-4">
                <p className="sr-only">{allowanceText.headline}</p>
                <div aria-hidden="true">
                  <p className="text-xs text-fg-muted">Available appointments</p>
                  <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{allowance.fit}</p>
                </div>
                <div aria-hidden="true">
                  <p className="text-xs text-fg-muted">More {allowance.open === 1 ? "person" : "people"} you can invite</p>
                  <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{allowance.open}</p>
                </div>
              </div>
              <WaitlistNavLink href="" className={buttonClasses({ size: "sm" })}>Re-check</WaitlistNavLink>
            </div>
            <p data-testid="allowance-note" className="text-xs leading-relaxed text-fg-muted">
              {allowanceService.name}. {allowanceText.note}
            </p>
          </>
        ) : (
          <p data-testid="allowance-unavailable" className="text-sm text-fg-muted">
            We couldn&rsquo;t check availability just now. <WaitlistNavLink className="underline" href="">Reload the page</WaitlistNavLink> to see how many people you can invite.
            Availability can change; invitations don&rsquo;t reserve appointments.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-4 border-t border-line pt-1 -mb-2">
          <span data-testid="allowance-as-of" className="text-xs text-fg-muted">Checked at {allowanceAsOf}</span>
          <div className="[&_a]:inline-flex [&_a]:items-center [&_p]:sr-only"><OverInviteLink isOwner={practitioner.role === "owner"} /></div>
        </div>
      </section>
      <WorkspaceQueue
        initialView={currentView}
        waiting={waitingCount}
        invited={bySection.get("invited")?.total ?? 0}
        responses={responseCount}
        responseLabel={declineAnswersOn ? "open follow-ups" : "replies to review"}
        searchMin={SEARCH_MIN}
        searchMax={SEARCH_MAX}
      >
      <p className="sr-only">
        Waitlist entries: <span className="tabular-nums">{active}</span>
      </p>
      {expirySummaryLine && (
        <p data-workspace-section="invited" data-testid="invitation-expiry-summary" className="flex-wrap gap-x-1 text-sm text-fg-muted">
          {expirySummaryLine}{" "}
          <span className="text-xs">As of {allowanceAsOf}.</span>
        </p>
      )}
      <div data-workspace-section="history" className="flex-col gap-2">
        <h2 className="text-lg font-semibold">History</h2>
        <nav aria-label="Waitlist history" className="flex flex-wrap gap-x-5 text-sm" data-testid="waitlist-tools-nav">
          <WaitlistNavLink href={WAITLIST_RELEASED_PATH} className="inline-flex min-h-11 items-center underline">Released and expired history</WaitlistNavLink>
          <WaitlistNavLink href={WAITLIST_ARCHIVED_PATH} className="inline-flex min-h-11 items-center underline">Archived entries</WaitlistNavLink>
        </nav>
        {historyCount === 0 && !focusedStatus && <p className="text-sm text-fg-muted">No released or expired entries.</p>}
      </div>

      {invitesClosedInvitedOnly && (
        <section
          role="note"
          data-testid="invites-closed-invited-only"
          className="rounded-xl bg-status-neutral-surface p-4 text-sm text-status-neutral-fg"
        >
          <p>{INVITE_CLOSED_INVITED_ONLY_COPY}</p>
        </section>
      )}

      {invitesBlockedByAdmission && (
        <section
          role="status"
          data-testid="invites-blocked-admission"
          className={ATTENTION_CLASS}
        >
          <p>
            {invitesBlockedCopy}{" "}
            <WaitlistNavLink href="/settings/booking#new-client-admission" className="underline">
              Open Settings → Booking
            </WaitlistNavLink>
          </p>
        </section>
      )}

      <div data-workspace-section="responses" className="flex-col gap-3">
        <h2 className="text-lg font-semibold">Responses</h2>
        <p data-testid="declined-summary" className="text-sm text-fg-muted">
        {declinedSummaryText(declinedTotal)}
        {declinedTotal !== null && declinedTotal > 0 && !viewDeclined ? (
          <>
            {" "}
            <WaitlistNavLink href={`${QUEUE_PATH}?view=${DECLINED_VIEW}`} className="underline" data-testid="declined-view-link">
              View the people who declined
            </WaitlistNavLink>
          </>
        ) : null}
      </p>
          {(() => {
            if (attention.kind === "unknown") {
              return (
                <p className="text-sm text-fg-muted" role="status">
                  We couldn&rsquo;t check whether any invitation was used without a booking.
                  Reload to try again.
                </p>
              );
            }
            if (attention.total === 0) return null;
            return (
              <section
                id={declineAnswersOn ? undefined : "follow-up"}
                aria-labelledby="needs-attention-heading"
                className={ATTENTION_CLASS}
              >
                <h2 id="needs-attention-heading" className="font-medium">
                  Needs your attention ({attention.total})
                </h2>
                <p className="mt-1">
                  The booking didn&rsquo;t complete for {attention.total === 1 ? "this person" : "these people"}.
                  Their invitation has been used, so it can&rsquo;t be sent again. Please check
                  the calendar, then contact them to book a time.
                </p>
                <ul className="mt-2 list-disc pl-5">
                  {attention.shown.map((r) => (
                    <li key={r.id}>{r.name}</li>
                  ))}
                </ul>
                {attention.total > attention.shown.length && (
                  <p className="mt-1">
                    Showing {attention.shown.length} of {attention.total}.
                  </p>
                )}
                <p className="mt-2">
                  <WaitlistNavLink href={sectionHref("invited")} className="underline">
                    Open the Invited group
                  </WaitlistNavLink>{" "}
                  to close each one once it is resolved.
                </p>
              </section>
            );
          })()}

          {declineAnswersOn &&
            (followUps?.kind === "ok" ? (
              <DeclineFollowUpSection
                rows={followUps.rows}
                timeZone={studio.timezone ?? "UTC"}
                emailEnabled={declineOwnerEmailActivation().enabled}
                outbox={outbox}
                linkable={linkable}
                notice={followUpNotice}
                capped={followUps.capped === true}
                contacts={followUpContacts?.kind === "ok" ? followUpContacts.byEntry : null}
                renderedEntryIds={new Set(rows.map((r) => r.id))}
              />
            ) : (
              <p id="follow-up" className="scroll-mt-[calc(var(--settings-top,4.5rem)+4rem)] text-sm text-neutral-600 min-[700px]:scroll-mt-[calc(var(--settings-top,4.5rem)+1rem)] dark:text-neutral-400" role="status">
                We couldn&rsquo;t load the waitlist responses. Reload to try again.
              </p>
            ))}
          {declineEmail.kind === "ok" && <DeclineEmailFailedNotice failed={declineEmail.failed} atLeast={declineEmail.atLeast === true} />}
          {declined.kind === "ok" && declined.total > 0 && (
            <section
              aria-labelledby="declined-heading"
              data-testid="declined-card"
              className={ATTENTION_CLASS}
            >
              <h2 id="declined-heading" className="font-medium">
                Declined the offered times ({declined.total})
              </h2>
              <p className="mt-1">
                {declined.total === 1 ? "This person said" : "These people said"} none of the offered times
                suit them. {declined.total === 1 ? "They are" : "Each is"} off the waitlist for now and
                nobody has been told. Return {declined.total === 1 ? "them" : "each one"} to the waitlist to
                restore their original place. The same window can&rsquo;t be offered again, so send a
                different one.
              </p>
              <ul className="mt-2 list-disc pl-5">
                {declined.shown.map((r) => (
                  <li key={r.id}>{r.name}</li>
                ))}
              </ul>
              {declined.total > declined.shown.length && (
                <p className="mt-1">
                  Showing {declined.shown.length} of {declined.total}.
                </p>
              )}
              <p className="mt-2">
                <WaitlistNavLink href={sectionHref("released")} className="underline">
                  Open the Released group
                </WaitlistNavLink>{" "}
                to return each one.
              </p>
            </section>
          )}
          {replies.kind === "ok" && replies.n > 0 && (
            <section
              aria-labelledby="replies-heading"
              className={ATTENTION_CLASS}
            >
              <h2 id="replies-heading" className="font-medium">
                Replies to review ({replies.n})
              </h2>
              <p className="mt-1">
                {replies.n === 1 ? "Someone" : "Some people"} told us the offered times
                don&rsquo;t work. {replies.n === 1 ? "They were" : "Each was"} returned to the
                waiting list with their original join date when they replied.
              </p>
              <p className="mt-2">
                <WaitlistNavLink href={WAITLIST_REPLIES_PATH} className="underline">
                  Open the replies
                </WaitlistNavLink>
              </p>
            </section>
          )}

      {viewDeclined ? (
        <DeclinedSection
          people={declinedList}
          total={declinedTotal}
          timeZone={studio.timezone ?? "UTC"}
          answersOn={declineAnswersOn}
          followUps={followUps}
          scopedFollowUps={declinedScoped}
          contacts={declinedContacts?.kind === "ok" ? declinedContacts.byEntry : null}
          entryFactsUnreadable={declinedFactsUnreadable}
          linkableStatuses={new Set<string>(SECTION_STATUSES)}
          entryPages={declinedEntryPages}
          pageWindow={declinedWindow}
          backHref={QUEUE_PATH}
        />
      ) : null}
      </div>
      {!viewDeclined && !focusedStatus && waitingCount === 0 && (
        <div data-workspace-section="waiting" className="flex-col">
          <EmptyState title="Nobody is waiting right now." description="New-client requests from your booking page will appear here." />
        </div>
      )}
      {showQueueSections && visibleSections.map(({ status, heading }) => {
            const group = bySection.get(status);
            if (!group) return null;
            const focused = focusedStatus === status;
            if (!focused && group.total === 0) return null;
            const firstShown = group.from + 1;
            const lastShown = group.from + group.rows.length;
            const pastEnd = focused && group.rows.length === 0 && group.total > 0;
            const rowGrid = "md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_12.5rem]";
            const joinedDate = new Intl.DateTimeFormat("en-US", {
              month: "short", day: "numeric", year: "numeric", timeZone: studio.timezone,
            });
            const hasPrev = focused && pageNumber > 1;
            const hasNext = focused && lastShown < group.total;
            return (
              <section key={status} data-workspace-section={status} className="flex flex-col gap-3">
                <h3 className="text-sm font-semibold" data-testid={`waitlist-section-${status}`}>
                  {heading} <span className="tabular-nums">({group.total})</span>
                </h3>
                <p className="-mt-2 text-sm text-fg-muted">{STATUS_MEANING[status]}</p>

                {focused ? (
                  pastEnd ? (
                    <p className="text-sm text-fg-muted">
                      That page is past the end of this group, which holds{" "}
                      {group.total}.{" "}
                      <WaitlistNavLink
                        href={sectionHref(status)}
                        data-testid="waitlist-page-first"
                        className="underline"
                      >
                        Go to the first page
                      </WaitlistNavLink>
                    </p>
                  ) : group.total === 0 ? (
                    <p className="text-sm text-fg-muted">
                      Nobody is in this group right now.
                    </p>
                  ) : (
                    <p className="text-sm text-fg-muted">
                      Showing {firstShown}–{lastShown} of {group.total}.
                    </p>
                  )
                ) : (
                  group.rows.length < group.total && (
                    <p className="text-sm text-fg-muted">
                      {
}
                      Showing the first {group.rows.length} of {group.total}, in
                      queue order.{" "}
                      <WaitlistNavLink
                        href={sectionHref(status)}
                        data-testid={`waitlist-section-all-${status}`}
                        className="underline"
                      >
                        Show all {group.total}
                      </WaitlistNavLink>
                    </p>
                  )
                )}

                {group.rows.length > 0 && (
                  <div aria-hidden="true" className={`-mb-3 hidden gap-4 rounded-t-xl border border-line bg-surface-sunken px-4 py-2 text-xs font-medium text-fg-muted md:grid ${rowGrid}`}>
                    <span>Person</span><span>Joined</span><span>Availability</span><span>Action</span>
                  </div>
                )}
                <ul className="divide-y divide-line overflow-clip rounded-xl border-line bg-surface empty:hidden md:rounded-t-none [&:not(:empty)]:border">
                  {group.rows.map((row, index) => {
                    const claim = joinedAtClaim(row.joined_at_provenance, row.joined_at);
                    const days = mayRenderAsWait(claim) ? daysWaiting(claim.joinedAt, now) : null;
                    const claimNote = joinedAtNote(claim);
                    const origin = originLabel(row.source);
                    const availability =
                      preferenceByEntry === null ? null : (preferenceByEntry.get(row.id) ?? null);
                    const cycle = cycleByEntry === null ? null : cycleByEntry.get(row.id);
                    const elapsed = cycleByEntry === null ? undefined : cycle?.elapsed === true;
                    const redeemed =
                      cycleByEntry === null ? undefined : cycle?.redeemed === true;
                    const directInvite = INVITE_TO_BOOK_STATUSES.includes(row.status)
                      && !invitesBlockedByAdmission && allowance?.ok === true && allowance.open > 0;
                    const next = status === "waiting" && group.from === 0 && index === 0 && days !== null;
                    const state = rowState(row, { next, elapsed, redeemed, delivery: deliveryByEntry.get(row.id), declined: declined.kind === "ok" && declined.ids.has(row.id) });
                    return (
                      <li
                        key={row.id}
                        id={`entry-${row.id}`}
                        data-entry-id={row.id}
                        data-entry-status={row.status}
                        className="relative flex min-w-0 flex-col scroll-mt-20"
                      >
                        <LazyDetails className="peer/entry group/entry" data-testid="waitlist-entry-details" summary={
                          <summary className={cx("grid min-h-14 cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-sm [&::-webkit-details-marker]:hidden", DISCLOSURE_ROW_FEEDBACK, rowGrid)}>
                            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="min-w-0 break-words font-medium [overflow-wrap:anywhere]">{row.name}</span>
                              {state && <StatusPill tone={state.tone}>{state.label}</StatusPill>}
                            </span>
                            <span className="col-start-1 row-start-2 min-w-0 text-xs text-fg-muted md:col-auto md:row-auto md:text-sm">
                              {days === null ? "Join date unknown" : (
                                <>
                                  <span className="md:sr-only">Joined </span>
                                  <time dateTime={row.joined_at}>{joinedDate.format(new Date(row.joined_at))}</time>
                                  {claimNote && <span className="block text-xs">{claimNote}</span>}
                                </>
                              )}
                            </span>
                            <span className="col-start-1 row-start-3 min-w-0 text-xs text-fg-muted md:col-auto md:row-auto md:text-sm">
                              <span className="sr-only">Availability: </span>
                              {preferenceByEntry === null ? "Unavailable" : availability ? AVAILABILITY_PREFERENCE_LABEL[availability.preference] : "Not stated"}
                            </span>
                            <span className={cx("col-start-2 flex items-center gap-1 text-xs text-fg-muted md:col-auto md:row-auto md:text-sm", directInvite ? "row-start-3 md:pr-20" : "row-start-1")}>
                              <span>View details</span>
                              <span className="sr-only"> for {row.name}</span>
                              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={cx("size-4 shrink-0 group-open/entry:rotate-90", UI_TRANSITION)}><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>
                            </span>
                          </summary>
                          }>
                          <div className="flex flex-col gap-3 border-t border-line bg-surface-sunken px-4 py-4 sm:flex-row sm:items-start sm:justify-between">
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <p className="text-sm break-all text-fg-muted">
                            {row.email}
                          </p>
                          {row.phone && (
                            <p className="text-sm text-fg-muted">
                              {row.phone}
                            </p>
                          )}
                          {days === null ? (
                            <p className="text-sm text-fg-muted" data-testid="joined-unknown">
                              {UNKNOWN_JOINED_AT_COPY}
                            </p>
                          ) : (
                            <p className="text-sm text-fg-muted" data-testid="joined-known">
                              Joined {localLongDate(new Date(row.joined_at), studio.timezone)}
                              {claimNote && (
                                <span data-testid="joined-note"> ({claimNote})</span>
                              )}
                              {" · "}
                              <span className="tabular-nums">{ageLabel(days)}</span> waiting
                            </p>
                          )}
                          {origin && (
                            <p className="text-sm text-fg-muted" data-testid="entry-origin">
                              {origin}
                            </p>
                          )}
                          <EntryAvailability
                            entryId={row.id}
                            entryName={row.name}
                            availability={
                              preferenceByEntry === null
                                ? { kind: "unknown" }
                                : availability === null
                                  ? { kind: "unrecorded" }
                                  : {
                                      kind: "recorded",
                                      preference: availability.preference,
                                      confirmedAtLabel: availability.confirmedAt
                                        ? localLongDate(
                                            new Date(availability.confirmedAt),
                                            studio.timezone,
                                          )
                                        : null,
                                    }
                            }
                            action={setWaitlistAvailabilityFormAction}
                          />
                          <EntrySmsConsent
                            entryId={row.id}
                            entryName={row.name}
                            view={smsConsentView(row, studio.timezone)}
                            action={recordProspectSmsConsentFormAction}
                          />
                          {row.status === "invited" &&
                            (() => {
                              const raw = expiryByEntry.get(row.id);
                              const e = raw === undefined ? null : rowExpiry(raw, studio.timezone, now);
                              if (e === null) return null;
                              return (
                                <p
                                  data-testid="row-invitation-expiry"
                                  data-state={e.kind}
                                  className="text-sm text-fg-muted"
                                >
                                  {e.kind === "open"
                                    ? `Expires ${e.label}, in ${e.remaining}.`
                                    : `Deadline was ${e.label}. It has passed.`}
                                </p>
                              );
                            })()}
                          {row.status === "invited" &&
                            deliveryByEntry.has(row.id) && (
                              <p
                                data-testid="row-delivery-outcome"
                                data-disposition={deliveryByEntry.get(row.id)}
                                className="text-sm text-fg-muted"
                              >
                                {
                                  INVITATION_DELIVERY_COPY[
                                    deliveryByEntry.get(
                                      row.id,
                                    ) as InvitationDeliveryState
                                  ]
                                }
                              </p>
                            )}
                          {(row.status === "invited" || row.status === "released" || row.status === "expired") && (
                            <p
                              data-testid="row-status-meaning"
                              className="text-sm text-fg-muted"
                            >
                              {statusMeaning(row.status, {
                                invitationElapsed: elapsed,
                                invitationRedeemed: redeemed,
                                invitationFactsUnknown: cycleByEntry === null,
                                declinedByRecipient: declined.kind === "ok" && declined.ids.has(row.id),
                              })}
                            </p>
                          )}
                        </div>

                        <div
                          data-testid="row-controls"
                          className="flex w-full min-w-0 shrink-0 flex-col gap-2 sm:w-56"
                        >
                          {(
                            [
                              "release",
                              "close",
                              "expire",
                              "requeue",
                            ] as AdmissionAction[]
                          ).map(
                            (action) => {
                              const verdict = actionAvailability(action, row.status, {
                                invitationElapsed: elapsed,
                                invitationRedeemed: redeemed,
                                invitationFactsUnknown: cycleByEntry === null,
                              });
                              if (!verdict.available) return null;
                              const formAction =
                                action === "expire"
                                  ? expireWaitlistInvitationAction
                                  : ACTION_FORMS[action];
                              if (!formAction) return null;
                              const help = actionHelp(action, row.status);
                              return (
                                <form key={action} action={formAction}>
                                  <input type="hidden" name="entry_id" value={row.id} />
                                  <PendingButton
                                    data-testid={`waitlist-action-${action}`}
                                    fullWidth
                                    variant={action === "requeue" && row.status === "expired" ? "primary" : "secondary"}
                                  >
                                    {actionLabel(action, row.status)}
                                  </PendingButton>
                                  {help && (
                                    <span
                                      data-testid={`waitlist-action-help-${action}`}
                                      className="mt-1 block text-xs leading-snug text-fg-muted"
                                    >
                                      {help}
                                    </span>
                                  )}
                                </form>
                              );
                            },
                          )}

                          {row.status === "invited" && cycleByEntry === null && (
                            <span className="text-xs text-fg-muted">
                              This invitation&apos;s current state could not be
                              checked, so no action is offered for it. Refresh to
                              try again.
                            </span>
                          )}

                          {actionAvailability("remove", row.status).available && (
                          <details>
                            <summary className={buttonClasses({ fullWidth: true, className: "list-none select-none [&::-webkit-details-marker]:hidden" })}>
                              Remove
                            </summary>
                            <form
                              action={removeWaitlistEntryAction}
                              className="mt-2 flex flex-col gap-2"
                            >
                              <input type="hidden" name="entry_id" value={row.id} />
                              <p className="text-sm break-words text-fg-muted">
                                Take {row.name} off the waitlist? This cannot be
                                undone from here.{declineAnswersOn && " Removing also erases any answers they gave."}
                              </p>
                              <PendingButton variant="danger" busyLabel="Removing…">
                                Confirm removal
                              </PendingButton>
                            </form>
                          </details>
                          )}
                        </div>
                        </div>
                        </LazyDetails>

                          {INVITE_TO_BOOK_STATUSES.includes(row.status) && (
                            <LazyDetails
                              className={`w-full min-w-0 ${directInvite ? "" : "hidden peer-open/entry:block open:block"}`}
                              data-testid="row-invite"
                              summary={
                              <summary className={directInvite
                                ? buttonClasses({ variant: next ? "primary" : "secondary", size: "sm", className: "absolute! right-3 top-1.5 cursor-pointer list-none pointer-fine:top-3 [&::-webkit-details-marker]:hidden" })
                                : "mx-4 mb-3 flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden"}>
                                <span className={directInvite ? "sr-only" : ""}>Invite to book</span>
                                {directInvite && <span aria-hidden="true">Invite</span>}
                                <span className="sr-only"> {row.name}</span>
                                {allowanceText && (
                                  <span data-testid="row-allowance" className={directInvite ? "sr-only" : "font-normal text-fg-muted"}>
                                    {allowanceText.short}
                                  </span>
                                )}
                              </summary>
                              }
                            >
                              <InviteComposer
                                entryId={row.id}
                                entryName={row.name}
                                draft={emptyDraft()}
                                services={bookableServices}
                                estimateCapacity={estimateWindowCapacityAction}
                                capabilities={
                                  !invitesBlockedByAdmission
                                    ? admissionCommandAdapter.capabilities
                                    : null
                                }
                                unavailableReason={
                                  invitesBlockedByAdmission
                                    ? invitesBlockedCopy
                                    : null
                                }
                              />
                            </LazyDetails>
                          )}
                      </li>
                    );
                  })}
                </ul>

                {(hasPrev || hasNext) && (
                  <nav aria-label={`${heading} pages`} className="flex flex-wrap gap-2">
                    {hasPrev && (
                      <WaitlistNavLink
                        href={sectionHref(status, pageNumber - 1)}
                        data-testid="waitlist-page-prev"
                        className={NAV_LINK_CLASS}
                      >
                        Previous
                      </WaitlistNavLink>
                    )}
                    {hasNext && (
                      <WaitlistNavLink
                        href={sectionHref(status, pageNumber + 1)}
                        data-testid="waitlist-page-next"
                        className={NAV_LINK_CLASS}
                      >
                        Next
                      </WaitlistNavLink>
                    )}
                  </nav>
                )}
              </section>
            );
          })}
      <details className="group rounded-xl border border-line bg-surface">
        <summary className={cx("flex min-h-14 cursor-pointer list-none items-center gap-2 rounded-xl px-4 text-sm font-semibold [&::-webkit-details-marker]:hidden", DISCLOSURE_ROW_FEEDBACK)}>
          Invitation results <span className="font-normal text-fg-muted">Last {SUMMARY_PERIOD_DAYS} days</span>
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={cx("ml-auto size-4 shrink-0 text-fg-muted", DISCLOSURE_CHEVRON)}><path d="m3.5 6 4.5 4.5L12.5 6" /></svg>
        </summary>
        <div className="px-4 pb-4"><InvitationBookingSummary summary={bookingSummary} timeZone={studio.timezone} /></div>
      </details>
      </WorkspaceQueue>
      </div>
    </InviteOutcomeBoundary>
  );
}
