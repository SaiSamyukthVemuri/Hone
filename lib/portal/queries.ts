import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { ensureIntakeForClient } from "@/lib/intake/queries";
import type { ClientPortalMessage } from "@/lib/types/database";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { isPubliclyBookable } from "@/lib/booking/readiness";
import { isFreeConsultWaitlistOnlyReschedule } from "@/lib/booking/free-consult-reschedule-policy";
import { isConsultationService } from "@/lib/booking/consultation";
import { getNewClientAdmissionMode, newClientMayBook } from "@/lib/booking/new-client-admission";
import { dbErrorCode } from "@/lib/logging/error-class";
import { fetchAllRows } from "@/lib/export/paginate";

// Server-side queries that back the authenticated /portal home. Every
// function on this file expects the caller to have already resolved a
// portal session (lib/portal/session.ts) and to pass the (studioId,
// clientId) pair from that session. Nothing on this file looks up a
// session by cookie; nothing looks up a client by email; nothing reads
// data outside of the resolved (studioId, clientId) scope.
//
// Data exposure stance (see PR #121 review):
//   * Only client-safe surfaces. Appointment time + service + studio +
//     manage token. Intake LINK + status only, never answers. Studio
//     policies (cancellation, no-show) only.
//   * No clinical/charting/session_block/practitioner_notes data is
//     touched here. The functions are typed narrowly so a future
//     contributor cannot accidentally widen the select shape without
//     also widening the return type and tripping a code review.

export type PortalClientSummary = {
  id: string;
  studioId: string;
  firstName: string;
  fullName: string;
};

export type PortalStudioSummary = {
  id: string;
  name: string;
  timezone: string;
  cancellationPolicyText: string | null;
  noShowPolicyText: string | null;
  // Postcare fields the studio configured (same source the postcare
  // email renders from; we never invent a new postcare store). All
  // nullable: empty fields render nothing on the portal home.
  postcareAftercareText: string | null;
  postcareWarningSignsText: string | null;
  postcareProductRecommendationsText: string | null;
  postcareReviewUrl: string | null;
  postcareReviewPromptText: string | null;
  // Studio business contact email surfaced by the portal Contact
  // button. Reuses the same field that postcare emails fall back to
  // for "reply to" so we never hardcode a personal address. Null
  // means no contact button.
  postcareContactEmail: string | null;
};

export type PortalUpcomingAppointment = {
  id: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  serviceName: string;
  manageToken: string | null;
};

export type PortalIntakeStatus =
  | { kind: "complete" }
  | { kind: "outstanding"; url: string }
  | { kind: "unavailable" };

// Resolve the client + studio identity from the session's
// (studioId, clientId). Returns null when either row is missing or
// the client is archived, including an archive after sign-in. Undefined means
// the read failed. Neither case allows client data to render.
export async function getPortalIdentity(
  studioId: string,
  clientId: string,
): Promise<{
  client: PortalClientSummary;
  studio: PortalStudioSummary;
} | null | undefined> {
  const admin = createAdminClient();

  const { data: clientRow, error: clientErr } = await admin
    .from("clients")
    .select("id, name, studio_id, archived_at")
    .eq("id", clientId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (clientErr) return undefined;
  if (!clientRow) return null;
  if (clientRow.archived_at != null) return null;

  const { data: studioRow, error: studioErr } = await admin
    .from("studios")
    .select(
      "id, name, timezone, cancellation_policy_text, no_show_policy_text, postcare_aftercare_text, postcare_warning_signs_text, postcare_product_recommendations_text, postcare_review_url, postcare_review_prompt_text, postcare_contact_email",
    )
    .eq("id", studioId)
    .maybeSingle();
  if (studioErr) return undefined;
  if (!studioRow) return null;

  const fullName = (clientRow.name as string).trim() || "Client";
  const firstName = fullName.split(/\s+/)[0] || fullName;

  return {
    client: {
      id: clientRow.id as string,
      studioId: clientRow.studio_id as string,
      firstName,
      fullName,
    },
    studio: {
      id: studioRow.id as string,
      name: studioRow.name as string,
      timezone: studioRow.timezone as string,
      cancellationPolicyText:
        (studioRow.cancellation_policy_text as string | null) ?? null,
      noShowPolicyText:
        (studioRow.no_show_policy_text as string | null) ?? null,
      postcareAftercareText:
        (studioRow.postcare_aftercare_text as string | null) ?? null,
      postcareWarningSignsText:
        (studioRow.postcare_warning_signs_text as string | null) ?? null,
      postcareProductRecommendationsText:
        (studioRow.postcare_product_recommendations_text as string | null) ??
        null,
      postcareReviewUrl:
        (studioRow.postcare_review_url as string | null) ?? null,
      postcareReviewPromptText:
        (studioRow.postcare_review_prompt_text as string | null) ?? null,
      postcareContactEmail:
        (studioRow.postcare_contact_email as string | null) ?? null,
    },
  };
}

// PR #260: appointment tokens are hashed at rest, so the raw column token
// is no longer readable here at render time. The portal mints the stateless
// HMAC token (expires at the appointment start) so the Manage button still
// lands on /manage/<token>; /manage, /cancel, and /reschedule all accept
// the HMAC fallback. Minting needs APPOINTMENT_SIGNING_SECRET; if it is
// unset we degrade to a null manageToken (the page hides the button)
// rather than throwing the whole portal home.
function safeManageToken(appointmentId: string, startsAt: string): string | null {
  try {
    return generateCancellationToken(appointmentId, new Date(startsAt));
  } catch {
    return null;
  }
}

type UpcomingAppointmentRow = {
  id: string;
  starts_at: string;
  ends_at: string;
  duration_minutes: number;
  service: { name: string } | Array<{ name: string }> | null;
};

// Public rescheduling cancels the original and inserts a confirmed successor
// for the same studio/client. Staff moves keep the row and change its time.
// A successful empty result means "no upcoming appointments"; null means retry.
export async function getPortalUpcomingAppointments(
  studioId: string,
  clientId: string,
): Promise<PortalUpcomingAppointment[] | null> {
  try {
    const admin = createAdminClient();
    const nowIso = new Date().toISOString();
    const { data, error } = await fetchAllRows<UpcomingAppointmentRow>(async (from, to) => {
      const page = await admin
        .from("appointments")
        .select("id, starts_at, ends_at, duration_minutes, service:services!appointments_service_same_studio_fk(name)")
        .eq("studio_id", studioId)
        .eq("client_id", clientId)
        .eq("status", "confirmed")
        .gt("starts_at", nowIso)
        .order("starts_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
        .returns<UpcomingAppointmentRow[]>();
      // A missing response body is not an empty list of bookings.
      if (!page.error && !Array.isArray(page.data)) throw new Error("invalid_appointment_response");
      return page;
    }, { rowKey: (row) => row.id });
    if (error || !data) throw error ?? new Error("missing_appointment_response");

    return data.map((row) => {
      const service = Array.isArray(row.service) ? row.service[0] : row.service;
      return {
        id: row.id,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        durationMinutes: row.duration_minutes,
        serviceName: service?.name?.trim() || "Appointment",
        manageToken: safeManageToken(row.id, row.starts_at),
      };
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: "portal_upcoming_appointments_failed",
      code: dbErrorCode(error),
      timestamp: new Date().toISOString(),
    }));
    return null;
  }
}

// Pre-care instruction strings for the client's upcoming
// appointments. Service-level field (services.pre_care_instructions);
// the portal home groups by service name so a client with multiple
// upcoming appointments of the same service sees one entry. Empty /
// null pre-care strings are omitted at the source so an empty
// services row never produces a blank card.
//
// Scoped to (studioId, clientId) and to status=confirmed + future,
// matching the upcoming-appointments query. No clinical, charting,
// or treatment-plan fields are read.
export type PortalPreCareEntry = {
  serviceName: string;
  preCareText: string;
};

export async function getPortalUpcomingPreCare(
  studioId: string,
  clientId: string,
): Promise<PortalPreCareEntry[]> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  // Select only the columns we need to render pre-care; no notes,
  // practitioner_id, or treatment_plan_id are touched.
  const { data, error } = await admin
    .from("appointments")
    .select(
      "service:services(id, name, pre_care_instructions)",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("status", "confirmed")
    .gt("starts_at", nowIso)
    .order("starts_at", { ascending: true });
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_pre_care_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }

  type Row = {
    service:
      | { id: string; name: string; pre_care_instructions: string | null }
      | Array<{ id: string; name: string; pre_care_instructions: string | null }>
      | null;
  };
  const pick = <T>(v: T | T[] | null): T | null =>
    Array.isArray(v) ? (v[0] ?? null) : v;

  const byServiceId = new Map<string, PortalPreCareEntry>();
  for (const row of ((data ?? []) as unknown as Row[])) {
    const service = pick(row.service);
    if (!service) continue;
    const text = service.pre_care_instructions?.trim();
    if (!text) continue;
    if (byServiceId.has(service.id)) continue;
    byServiceId.set(service.id, {
      serviceName: service.name?.trim() || "Appointment",
      preCareText: text,
    });
  }
  return Array.from(byServiceId.values());
}

// Resolve intake status for the portal home. Reuses the same
// ensureIntakeForClient helper the booking action uses, so a
// returning client with a submitted/reviewed intake sees "Intake
// complete" and a client with an in-progress intake gets a fresh
// link. We never expose intake answers from this surface.
export async function getPortalIntakeStatus(
  studioId: string,
  clientId: string,
): Promise<PortalIntakeStatus> {
  const admin = createAdminClient();

  // First: is the latest intake submitted/reviewed? If so, return
  // "complete" without minting a new link.
  const { data: latest, error: latestErr } = await admin
    .from("client_intake_forms")
    .select("id, status")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestErr) {
    console.error(
      JSON.stringify({
        event: "portal_intake_status_failed",
        code: dbErrorCode(latestErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { kind: "unavailable" };
  }
  if (latest && (latest.status === "submitted" || latest.status === "reviewed")) {
    return { kind: "complete" };
  }

  // Otherwise mint or refresh the intake link via the existing helper.
  // ensureIntakeForClient creates an in-progress row when none exists
  // and returns a fresh signed link; we surface that as "outstanding".
  const ensured = await ensureIntakeForClient({
    studioId,
    clientId,
    appOrigin: getRequiredAppOrigin(),
  });
  if (!ensured) return { kind: "unavailable" };
  return { kind: "outstanding", url: ensured.url };
}

// Secure portal messages visible to this client on this studio.
// Filters published + non-archived; the partial index
// client_portal_messages_unreviewed_idx (migration 0053) keeps the
// common "any unreviewed?" lookup cheap. We deliberately do NOT
// pull notification_email_* fields; those are practitioner-side
// audit and never reach the client surface.
//
// Scoped strictly by (studioId, clientId). The portal page resolves
// both from getCurrentPortalSession() and passes them in; callers
// must never accept these from the URL or from form data.
export type PortalMessageForClient = Pick<
  ClientPortalMessage,
  | "id"
  | "subject"
  | "body"
  | "published_at"
  | "client_reviewed_at"
>;

// PR #129. Client-side reply row shape. Only the fields the portal UI
// actually renders are selected; the studio-facing notification_email_*
// audit columns and practitioner_seen_at are intentionally NOT
// surfaced to the portal because the client should not see whether
// the studio has read their reply yet, only that the reply was
// posted. Same scope rules as PortalMessageForClient: every read goes
// through the resolved (studioId, clientId) session pair.
export type PortalReplyForClient = {
  id: string;
  message_id: string;
  body: string;
  created_at: string;
};

export async function getPortalMessagesForClient(
  studioId: string,
  clientId: string,
): Promise<PortalMessageForClient[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_portal_messages")
    .select("id, subject, body, published_at, client_reviewed_at")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("status", "published")
    .is("archived_at", null)
    .order("published_at", { ascending: false });
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_messages_for_client_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  return (data ?? []) as PortalMessageForClient[];
}

// PR #129. Portal-side fetch of every reply the current client has
// posted across their visible messages. Returns a flat array sorted
// by created_at ascending so the portal page can render the oldest
// reply first under its parent message (the conversation reads
// top-down). Scoping is the same three-clause guard the
// markPortalMessageReviewedAction uses: studio_id + client_id +
// archived_at IS NULL. We do NOT filter by message_id here because
// the parent-list query already returned the set of visible
// messages; the portal page groups in memory.
export async function getPortalRepliesForClient(
  studioId: string,
  clientId: string,
): Promise<PortalReplyForClient[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("client_portal_message_replies")
    .select("id, message_id, body, created_at")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("archived_at", null)
    .order("created_at", { ascending: true });
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_replies_for_client_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  return (data ?? []) as PortalReplyForClient[];
}

// Resolve an active non-archived client by normalized email scoped
// to a single studio. Used by the studio-scoped /portal/login
// surface (?studio=<slug>). Returns 0..N matches; the caller
// (requestPortalMagicLinkAction) enforces the same single-match-
// per-studio gate the unscoped path uses on the global pool. A
// client who happens to belong to multiple studios is therefore
// reachable through whichever studio their visitor reached the
// login surface from, even when the same email exists on an
// active row in another studio. Archived clients are filtered at
// the lookup level so this function never reveals their existence.
//
// IMPORTANT: callers must treat an empty array the same as a
// populated one from the visitor's perspective; the public-facing
// success message is generic regardless of how many matches existed
// (including zero).
export async function findActiveClientsForStudioPortalLogin(
  emailNormalized: string,
  studioId: string,
): Promise<Array<{ studioId: string; clientId: string }>> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("clients")
    .select("id, studio_id")
    .eq("normalized_email", emailNormalized)
    .eq("studio_id", studioId)
    .is("archived_at", null);
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_login_studio_scoped_lookup_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  return (data ?? []).map((row) => ({
    studioId: row.studio_id as string,
    clientId: row.id as string,
  }));
}

// Resolve an active non-archived client by normalized email across
// every studio. Returns the matching (studio_id, client_id) pairs so
// the magic-link sender can fan out one email per pair. Archived
// clients are filtered out at the lookup level so this function
// never reveals their existence.
//
// IMPORTANT: callers must treat an empty array result the same as a
// populated one from the visitor's perspective; the public-facing
// success message is generic regardless of how many matches existed.
export async function findActiveClientsForPortalLogin(
  emailNormalized: string,
): Promise<Array<{ studioId: string; clientId: string }>> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("clients")
    .select("id, studio_id")
    .eq("normalized_email", emailNormalized)
    .is("archived_at", null);
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_login_lookup_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return [];
  }
  return (data ?? []).map((row) => ({
    studioId: row.studio_id as string,
    clientId: row.id as string,
  }));
}

// Practitioner-side portal-access summary for a client (PR: Send portal link).
// Read-only, studio-scoped: the most recent magic link ISSUED to this client
// (client_portal_magic_links.created_at) and the last time they were seen in the
// portal (client_portal_sessions.last_seen_at). No new table: these already
// exist. Returns ISO strings or null. Never returns tokens.
export async function getPortalAccessSummary(
  studioId: string,
  clientId: string,
): Promise<{ lastLinkSentAt: string | null; lastSeenAt: string | null }> {
  const admin = createAdminClient();
  const { data: lastLink } = await admin
    .from("client_portal_magic_links")
    .select("created_at")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: lastSession } = await admin
    .from("client_portal_sessions")
    .select("last_seen_at")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .not("last_seen_at", "is", null)
    .order("last_seen_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return {
    lastLinkSentAt: (lastLink?.created_at as string | null) ?? null,
    lastSeenAt: (lastSession?.last_seen_at as string | null) ?? null,
  };
}

// Recent portal access/send events for a client (Portal Access PR 3).
// Studio-scoped, newest first. FAIL-SOFT: returns [] on any error, including
// the pre-migration case where client_portal_access_events does not exist yet,
// so the practitioner status card degrades gracefully. Never returns tokens.
export type PortalAccessEventRow = {
  id: string;
  eventType: string;
  channel: string | null;
  practitionerId: string | null;
  createdAt: string;
};
export async function getRecentPortalAccessEvents(
  studioId: string,
  clientId: string,
  limit = 5,
): Promise<PortalAccessEventRow[]> {
  const admin = createAdminClient();
  try {
    const { data, error } = await admin
      .from("client_portal_access_events")
      .select("id, event_type, channel, practitioner_id, created_at")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return data.map((r) => ({
      id: r.id as string,
      eventType: r.event_type as string,
      channel: (r.channel as string | null) ?? null,
      practitionerId: (r.practitioner_id as string | null) ?? null,
      createdAt: r.created_at as string,
    }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// EMERG-PORTAL-REBOOK-01 — THE ONE SERVER-AUTHORIZED SERVICE READ.
// ---------------------------------------------------------------------------

export type PortalBookableService = {
  id: string;
  name: string;
  /** The column the slot generator and create_public_appointment both key on. */
  default_duration_minutes: number;
  pre_care_instructions: string | null;
  modality: string | null;
};

/**
 * The services a portal client may currently choose, for ONE studio.
 *
 * WHY THIS EXISTS AT ALL, AND WHY IT IS ADMIN-SCOPED.
 *
 * `getActiveServices` in lib/booking/queries.ts reads through the ordinary
 * Supabase client, whose scope comes from a PRACTITIONER's Supabase auth
 * session. Migration 0173 restricts `services` SELECT to authenticated studio
 * members. A portal client has no such session — the portal is a separate realm
 * keyed on the `hone_portal_session` cookie (lib/portal/session.ts) — so that
 * function returns an EMPTY LIST here rather than an error, and a returning
 * client would simply be shown no services at all. That is the P1 this replaces.
 *
 * The fix is a bounded portal-specific read, not a weakened RLS policy and not
 * a change to `getActiveServices`, which every practitioner surface depends on.
 *
 * WHAT CARRIES THE TENANCY GUARANTEE. `studioId` must come from
 * `getCurrentPortalSession()`. It is applied as a QUERY FILTER together with
 * `active = true`, so a service belonging to another studio, or a deactivated
 * one, is ABSENT from the result rather than present-and-rejected. There is no
 * slug, no browser-supplied studio id and no browser-supplied service ownership
 * anywhere in this path.
 *
 * ONE READ FOR THREE JOBS. The rendered menu, the validation of the submitted
 * choice, and the duration handed to slot generation and to the appointment
 * command all come from THIS function's result, through
 * `pickPortalBookableService` below. They therefore cannot drift: a service the
 * menu would not show is a service the validator cannot find.
 *
 * ORDER MATCHES THE PUBLIC BOOKING MENU — `sort_order` then `name`, the order
 * the practitioner arranged in Settings -> Services. A returning client should
 * not see a different menu from the one on /book/<slug>.
 *
 * EMERG-01 APPLIES HERE TOO. A studio's free consultation, while its new-client
 * intake is waitlisted, is cancel-only: the cancel page tells the client they
 * "will need to join the waitlist before booking another free consultation".
 * A portal session must not book it again, or cancel-then-rebook becomes the
 * self-service move /reschedule already refuses. The decision is the canonical
 * `isFreeConsultWaitlistOnlyReschedule`, fed the studio's own slug read here by
 * `studioId` (never a browser value), so the menu, the slot loaders and the
 * commit all lose that one service together. Every other service is unchanged.
 *
 * TWO AUTHORITIES, EITHER ONE SUFFICES. The env list above is EMERG-01's own.
 * A portal booking is also a NEW booking, so the studio's new-client admission
 * mode (stored mode, set_at and the legacy env bridge, read by the canonical
 * `getNewClientAdmissionMode`) decides it too: anything but `open` means the
 * free consultation is not self-bookable here. (EMERG-01 keeps admission mode
 * away from RESCHEDULING an already-confirmed appointment; this is not that.)
 * The mode is read only when the menu holds a free consultation, and an
 * unreadable mode returns null, never a menu that might offer one.
 *
 * ESTABLISHED CLIENTS KEEP IT. The rule exists to stop a NEW client (one who
 * came in through the waitlist and cancelled) re-booking the front door
 * without a fresh invitation. An ESTABLISHED client keeps the free
 * consultation in the portal; see `readClientEstablished` below for the rule
 * (a `completed` appointment, or a valid charted treatment session not on a no-show visit, at this
 * studio). A past `confirmed` booking alone never counts. The history is read
 * only when a service is actually in scope, and an unreadable history returns
 * null, never a menu.
 *
 * RETURNS NULL ON A READ FAILURE, never an empty array. "This studio offers
 * nothing" and "the query did not answer" are different facts, and only the
 * first one may ever be shown as an empty menu.
 */
export async function getPortalBookableServices(
  studioId: string,
  clientId: string,
): Promise<PortalBookableService[] | null> {
  const admin = createAdminClient();
  const [{ data, error }, studioRead] = await Promise.all([
    admin
      .from("services")
      .select("id, name, default_duration_minutes, pre_care_instructions, modality, price_cents")
      .eq("studio_id", studioId)
      .eq("active", true)
      .order("sort_order", { ascending: true })
      .order("name"),
    admin.from("studios").select("slug").eq("id", studioId).maybeSingle(),
  ]);
  if (error) {
    console.error(
      JSON.stringify({
        event: "portal_bookable_services_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return null;
  }
  // The slug decides EMERG-01 below. An unread studio row is a failed read, not
  // "no policy": answering a menu without it could offer a waitlist-only service.
  if (studioRead.error || !studioRead.data) {
    console.error(
      JSON.stringify({
        event: "portal_bookable_services_failed",
        code: dbErrorCode(studioRead.error),
        timestamp: new Date().toISOString(),
      }),
    );
    return null;
  }
  const studioSlug = (studioRead.data.slug as string | null) ?? null;
  const rows = data ?? [];
  const policyService = (s: (typeof rows)[number]) => ({
    name: (s.name as string | null) ?? "",
    modality: (s.modality as string | null) ?? null,
    price_cents: (s.price_cents as number | null) ?? null,
  });
  const isFreeConsultation = (s: (typeof rows)[number]) => {
    const service = policyService(s);
    return service.price_cents === 0 && isConsultationService(service);
  };
  let admissionOpen = true;
  if (rows.some(isFreeConsultation)) {
    const admission = await getNewClientAdmissionMode({ id: studioId, slug: studioSlug });
    if (!admission.ok) {
      console.error(
        JSON.stringify({
          event: "portal_bookable_services_failed",
          code: "admission_unreadable",
          timestamp: new Date().toISOString(),
        }),
      );
      return null;
    }
    admissionOpen = newClientMayBook(admission);
  }
  const inScope = (s: (typeof rows)[number]) =>
    isFreeConsultWaitlistOnlyReschedule({ studioSlug, service: policyService(s) }) ||
    (isFreeConsultation(s) && !admissionOpen);
  let established = false;
  if (rows.some(inScope)) {
    const read = await readClientEstablished(admin, studioId, clientId);
    if (!read.ok) {
      console.error(
        JSON.stringify({
          event: "portal_bookable_services_failed",
          code: read.code,
          timestamp: new Date().toISOString(),
        }),
      );
      return null;
    }
    established = read.established;
  }
  return rows
    .filter((s) => established || !inScope(s))
    .map((s) => ({
    id: s.id as string,
    name: ((s.name as string | null) ?? "").trim() || "Appointment",
    default_duration_minutes: s.default_duration_minutes as number,
    pre_care_instructions: (s.pre_care_instructions as string | null) ?? null,
    modality: (s.modality as string | null) ?? null,
  }));
}

/** Page size for the sessions walk (bounds each request's id list, not the answer). */
const ESTABLISHED_SESSION_PAGE = 100;

/**
 * Is the portal session's client ESTABLISHED at this studio? (Sam approved this
 * rule on 7 Dec.)
 *
 * Established means EITHER
 *   (a) an appointment here with status `completed`. Only
 *       mark_appointment_complete sets it, and it writes an audit row; OR
 *   (b) a VALID CHARTED treatment session here: a `sessions` row with
 *       deleted_at IS NULL and record_status <> 'void', NOT linked (0068
 *       appointment_id) to an appointment marked `no_show`, that holds at least
 *       one live session block, electrolysis entry or laser entry. That is the
 *       charted-content rule of lib/sessions/charted-session.ts; an empty
 *       session row (start_session creates one the moment a modality is tapped)
 *       is not a treatment.
 *
 * NO-SHOW CONFLICT: a chart on a visit marked no_show contradicts that record,
 * so it does not establish attendance until the record is corrected. A
 * separate completed visit or a separate valid chart still qualifies.
 *
 * NEVER COUNTS: a past `confirmed` booking (not proof of attendance: it may be
 * an unrecorded no-show), `no_show`, `cancelled`, a future booking, and
 * imported treatment memories (0089: imported history "must NOT be treated as
 * charted-live-in-Hone clinical records").
 *
 * EXACT, NO CAP: the live sessions are walked page by page, newest first, until
 * a valid chart is found or the history ends, so the answer does not depend on
 * how many empty sessions the client has.
 *
 * Every read is scoped to the session's studioId (and clientId where the table
 * has one; the linked-appointment and charting reads take only ids that came
 * from that scoped sessions read), selects ids only (no clinical content), and
 * the session reads run only when (a) did not already answer. This only gates
 * OFFERING and BOOKING a new free consultation; it reads, and writes, nothing
 * about the client's existing bookings. Any failed read is `{ ok: false }`: the
 * caller shows "unavailable", never a menu.
 */
async function readClientEstablished(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
  clientId: string,
): Promise<{ ok: true; established: boolean } | { ok: false; code: string }> {
  const completed = await admin
    .from("appointments")
    .select("id")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("status", "completed")
    .limit(1);
  if (completed.error || !completed.data) return { ok: false, code: dbErrorCode(completed.error) };
  if (completed.data.length > 0) return { ok: true, established: true };

  for (let from = 0; ; from += ESTABLISHED_SESSION_PAGE) {
    const sessions = await admin
      .from("sessions")
      .select("id, appointment_id")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .is("deleted_at", null)
      .neq("record_status", "void")
      .order("started_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + ESTABLISHED_SESSION_PAGE - 1);
    if (sessions.error || !sessions.data) return { ok: false, code: dbErrorCode(sessions.error) };
    const page = sessions.data as Array<{ id: string; appointment_id: string | null }>;

    // Drop sessions whose linked appointment is marked no_show.
    const linked = [...new Set(page.map((s) => s.appointment_id).filter((id): id is string => !!id))];
    let noShow = new Set<string>();
    if (linked.length > 0) {
      const conflicts = await admin
        .from("appointments")
        .select("id")
        .eq("studio_id", studioId)
        .eq("status", "no_show")
        .in("id", linked);
      if (conflicts.error || !conflicts.data) return { ok: false, code: dbErrorCode(conflicts.error) };
      noShow = new Set(conflicts.data.map((a) => a.id as string));
    }
    const ids = page.filter((s) => !s.appointment_id || !noShow.has(s.appointment_id)).map((s) => s.id);

    if (ids.length > 0) {
      const charted = await Promise.all(
        (["session_blocks", "electrolysis_entries", "laser_entries"] as const).map((table) =>
          admin.from(table).select("id").in("session_id", ids).is("deleted_at", null).limit(1),
        ),
      );
      const failed = charted.find((r) => r.error || !r.data);
      if (failed) return { ok: false, code: dbErrorCode(failed.error) };
      if (charted.some((r) => (r.data ?? []).length > 0)) return { ok: true, established: true };
    }
    if (page.length < ESTABLISHED_SESSION_PAGE) return { ok: true, established: false };
  }
}

/**
 * Select ONE service out of the studio-scoped list above.
 *
 * A plain array lookup, deliberately: the tenancy and `active` decisions were
 * already made by the query that produced `services`, so this cannot
 * accidentally admit a row those filters excluded. A cross-studio or inactive
 * service id simply is not in the list and yields null, which every caller
 * turns into the generic refusal.
 */
export function pickPortalBookableService(
  services: readonly PortalBookableService[],
  serviceId: string,
): PortalBookableService | null {
  return services.find((s) => s.id === serviceId) ?? null;
}

/** The studio's booking-calendar settings for the portal rebooking surface. */
export type PortalBookingWindow = {
  timezone: string;
  publicBookingHorizonMonths: number | null;
};

/**
 * Timezone + booking horizon for the session's studio.
 *
 * Scoped by the SESSION's studio id. Returns null when the row cannot be read,
 * so the caller can say "unavailable" rather than inventing a default calendar.
 */
export async function getPortalBookingWindow(
  studioId: string,
): Promise<PortalBookingWindow | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("studios")
    .select("timezone, public_booking_horizon_months")
    .eq("id", studioId)
    .maybeSingle();
  if (error || !data) {
    console.error(
      JSON.stringify({
        event: "portal_booking_window_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return null;
  }
  return {
    timezone: data.timezone as string,
    publicBookingHorizonMonths:
      (data.public_booking_horizon_months as number | null) ?? null,
  };
}

/**
 * Is this studio publicly bookable AT ALL, by the same predicate the public
 * surfaces and the appointment command both enforce?
 *
 * WHY THE PORTAL NEEDS THIS AND CANNOT INFER IT FROM SLOTS.
 *
 * `getAvailableSlots` resolves a day as `override ?? weekly default`
 * (lib/booking/slots.ts:pickDayWindow), so a ONE-OFF open override produces
 * offerable times on a studio that has NO open studio-wide weekly day at all.
 * `create_public_appointment` (0170) refuses that studio unconditionally with
 * `public_booking_unavailable`, because its readiness clause requires at least
 * one open weekly default. Without this gate the portal offers times that are
 * impossible to book — a button that can never work.
 *
 * THE PREDICATE IS SHARED, NOT RESTATED. `isPubliclyBookable` is the same pure
 * function the public booking page, the public slot action and the dashboard
 * checklist ask, so the portal cannot drift from them.
 *
 * THE WEEKLY-DAY READ TAKES THE STRICTER `practitioner_id IS NULL` FORM — the
 * one the command actually enforces and the one the studio-wide slot loader
 * builds from. The public action's own copy omits that filter, so a
 * practitioner-scoped row could satisfy it while the command still refused;
 * matching the command is the point of the gate.
 *
 * Returns null when either read fails. A read that did not answer is NOT "this
 * studio is closed", and the caller must surface it as unavailable rather than
 * as an absence of times.
 */
export async function getPortalBookingReadiness(
  studioId: string,
): Promise<boolean | null> {
  const admin = createAdminClient();
  const [services, days] = await Promise.all([
    admin
      .from("services")
      .select("id")
      .eq("studio_id", studioId)
      .eq("active", true)
      .limit(1),
    admin
      .from("studio_availability_default")
      .select("is_open, open_time, close_time")
      .eq("studio_id", studioId)
      .is("practitioner_id", null)
      .eq("is_open", true),
  ]);
  if (services.error || days.error) {
    console.error(
      JSON.stringify({
        event: "portal_booking_readiness_failed",
        code: services.error ? dbErrorCode(services.error) : dbErrorCode(days.error),
        timestamp: new Date().toISOString(),
      }),
    );
    return null;
  }
  const openAvailabilityDaysCount = (days.data ?? []).filter(
    (d) =>
      d.is_open === true &&
      typeof d.open_time === "string" &&
      typeof d.close_time === "string",
  ).length;
  return isPubliclyBookable({
    activeServicesCount: (services.data ?? []).length,
    openAvailabilityDaysCount,
  });
}
