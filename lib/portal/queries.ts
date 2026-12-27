import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientDisplayName } from "@/lib/clients/identity";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { openIntakeForInlineView } from "@/lib/intake/queries";
import { parseBookingIntakePolicy } from "@/lib/booking/card-slot-contract";
import type { Client, ClientPortalMessage, Studio } from "@/lib/types/database";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { todayInTz } from "@/lib/booking/tz";
import { dueTodayLine } from "@/lib/booking/visit-display";
import { isPubliclyBookable } from "@/lib/booking/readiness";
import { isFreeConsultWaitlistOnlyReschedule } from "@/lib/booking/free-consult-reschedule-policy";
import { isConsultationService } from "@/lib/booking/consultation";
import { getNewClientAdmissionMode, newClientMayBook } from "@/lib/booking/new-client-admission";
import { dbErrorCode } from "@/lib/logging/error-class";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { fetchAllRows } from "@/lib/export/paginate";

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
  postcareAftercareText: string | null;
  postcareWarningSignsText: string | null;
  postcareProductRecommendationsText: string | null;
  postcareReviewUrl: string | null;
  postcareReviewPromptText: string | null;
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
  | { kind: "not_requested" }
  | { kind: "unavailable" };

type PortalIdentityRow = Pick<Client, "id" | "name" | "preferred_name" | "studio_id" | "archived_at"> & {
  studio: Pick<Studio,
    | "id" | "name" | "timezone" | "cancellation_policy_text" | "no_show_policy_text"
    | "postcare_aftercare_text" | "postcare_warning_signs_text" | "postcare_product_recommendations_text"
    | "postcare_review_url" | "postcare_review_prompt_text" | "postcare_contact_email"
  > | null;
};

export async function getPortalIdentity(
  studioId: string,
  clientId: string,
): Promise<{
  client: PortalClientSummary;
  studio: PortalStudioSummary;
} | null | undefined> {
  const admin = createAdminClient();

  const { data: clientRow, error } = await admin
    .from("clients")
    .select(`
      id, name, preferred_name, studio_id, archived_at,
      studio:studios(
        id, name, timezone, cancellation_policy_text, no_show_policy_text,
        postcare_aftercare_text, postcare_warning_signs_text, postcare_product_recommendations_text,
        postcare_review_url, postcare_review_prompt_text, postcare_contact_email
      )
    `)
    .eq("id", clientId)
    .eq("studio_id", studioId)
    .is("archived_at", null)
    .maybeSingle<PortalIdentityRow>();
  if (error) return undefined;
  if (!clientRow || clientRow.archived_at != null) return null;
  const studioRow = clientRow.studio;
  if (clientRow.id !== clientId || clientRow.studio_id !== studioId || clientRow.archived_at !== null) return undefined;
  if (studioRow === null) return null;
  if (studioRow?.id !== studioId) return undefined;

  const fullName = clientDisplayName(clientRow) || "Client";
  const firstName = fullName.split(/\s+/)[0] || fullName;

  return {
    client: {
      id: clientRow.id,
      studioId: clientRow.studio_id,
      firstName,
      fullName,
    },
    studio: {
      id: studioRow.id,
      name: studioRow.name,
      timezone: studioRow.timezone,
      cancellationPolicyText: studioRow.cancellation_policy_text ?? null,
      noShowPolicyText: studioRow.no_show_policy_text ?? null,
      postcareAftercareText: studioRow.postcare_aftercare_text ?? null,
      postcareWarningSignsText: studioRow.postcare_warning_signs_text ?? null,
      postcareProductRecommendationsText: studioRow.postcare_product_recommendations_text ?? null,
      postcareReviewUrl: studioRow.postcare_review_url ?? null,
      postcareReviewPromptText: studioRow.postcare_review_prompt_text ?? null,
      postcareContactEmail: studioRow.postcare_contact_email ?? null,
    },
  };
}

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

export async function getPortalIntakeStatus(
  studioId: string,
  clientId: string,
): Promise<PortalIntakeStatus> {
  const admin = createAdminClient();

  const [{ data: latest, error: latestErr }, { data: studio, error: studioErr }] = await Promise.all([
    admin
      .from("client_intake_forms")
      .select("id, status, requested_at")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin.from("studios").select("booking_intake_policy").eq("id", studioId).maybeSingle(),
  ]);
  if (latestErr || studioErr) {
    console.error(
      JSON.stringify({
        event: "portal_intake_status_failed",
        code: dbErrorCode(latestErr ?? studioErr),
        timestamp: new Date().toISOString(),
      }),
    );
    return { kind: "unavailable" };
  }
  if (latest && (latest.status === "submitted" || latest.status === "reviewed")) {
    return { kind: "complete" };
  }
  // Constraint: "Don't ask online" creates no intake on sign-in; only a staff request is shown.
  if (parseBookingIntakePolicy(studio?.booking_intake_policy) === "not_requested" && !latest?.requested_at) {
    return { kind: "not_requested" };
  }

  const ensured = await openIntakeForInlineView({
    studioId,
    clientId,
    appOrigin: getRequiredAppOrigin(),
  });
  if (!ensured) return { kind: "unavailable" };
  return { kind: "outstanding", url: ensured.url };
}

export type PortalMessageForClient = Pick<
  ClientPortalMessage,
  | "id"
  | "subject"
  | "body"
  | "published_at"
  | "client_reviewed_at"
>;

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

export type PortalBookableService = {
  id: string;
  name: string;
  default_duration_minutes: number;
  pre_care_instructions: string | null;
  modality: string | null;
};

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

export async function getPortalBookingQuote(
  admin: SupabaseClient,
  { studioId, clientId, serviceId, studioTimezone }: {
    studioId: string;
    clientId: string;
    serviceId: string;
    studioTimezone: string;
  },
): Promise<{ ok: true; serviceName: string | null; dueLine: string } | { ok: false }> {
  const { data: service, error: serviceError } = await admin
    .from("services")
    .select("name, price_cents, active")
    .eq("studio_id", studioId)
    .eq("id", serviceId)
    .maybeSingle();
  if (serviceError) {
    console.error(JSON.stringify({ event: "portal_booking_quote_service_read_failed", code: dbErrorCode(serviceError) }));
    return { ok: false };
  }
  const serviceName = (service?.name as string | undefined) ?? null;
  const dueOnly = { ok: true as const, serviceName, dueLine: dueTodayLine(null) };
  if (!serviceName || !service?.active || service.price_cents == null) return dueOnly;

  const today = todayInTz(studioTimezone);
  const { data: rules, error } = await fetchAllRows<{ service_name: string }>((from, to) =>
    admin
      .from("client_pricing")
      .select("service_name")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .lte("effective_from", today)
      .order("id")
      .range(from, to),
  );
  if (error || rules == null) {
    console.error(JSON.stringify({ event: "portal_booking_quote_pricing_read_failed", code: dbErrorCode(error) }));
    return dueOnly;
  }
  const serviceKey = serviceName.trim().toLowerCase();
  if (rules.some((row) => row.service_name.trim().toLowerCase() === serviceKey)) return dueOnly;
  return { ok: true, serviceName, dueLine: dueTodayLine(service.price_cents as number) };
}

const ESTABLISHED_SESSION_PAGE = 100;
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
export function pickPortalBookableService(
  services: readonly PortalBookableService[],
  serviceId: string,
): PortalBookableService | null {
  return services.find((s) => s.id === serviceId) ?? null;
}

export type PortalBookingWindow = {
  timezone: string;
  publicBookingHorizonMonths: number | null;
  visitBookingHref: string | null;
};

export async function getPortalBookingWindow(
  studioId: string,
): Promise<PortalBookingWindow | null> {
  const admin = createAdminClient();
  const readWindow = (includeRollout: boolean) => admin.from("studios")
    .select(includeRollout ? "timezone, public_booking_horizon_months, slug, booking_steps_v6_enabled" : "timezone, public_booking_horizon_months")
    .eq("id", studioId).maybeSingle<{
      timezone: string;
      public_booking_horizon_months: number | null;
      slug?: string | null;
      booking_steps_v6_enabled?: boolean;
    }>();
  const first = await readWindow(true);
  const { data, error } = isMissingColumnError(first.error, "booking_steps_v6_enabled") ? await readWindow(false) : first;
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
  const slug = data.slug?.trim();
  if (data.booking_steps_v6_enabled && !slug) return null;
  return {
    timezone: data.timezone,
    publicBookingHorizonMonths: data.public_booking_horizon_months ?? null,
    visitBookingHref: data.booking_steps_v6_enabled && slug ? `/book/${encodeURIComponent(slug)}/visit` : null,
  };
}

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
