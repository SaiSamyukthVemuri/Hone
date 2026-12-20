"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { verifyCancellationToken } from "@/lib/booking/tokens";
import { hashAppointmentToken } from "@/lib/booking/appointment-token";
import { limitTokenRoute, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { isFreeConsultWaitlistOnlyReschedule } from "@/lib/booking/free-consult-reschedule-policy";
import {
  clientManageDisabledMessage,
  clientManagePageAllowed,
} from "@/lib/booking/client-self-service-policy";
import { loadClientSelfServicePolicy } from "@/lib/booking/client-self-service-policy-store";
import { dbErrorCode } from "@/lib/logging/error-class";
import { decidePortalAccess, portalLinkForAppointment } from "@/lib/portal/return-link";
import { appointmentReturn } from "@/lib/portal/appointment-return";
import { getCurrentPortalSessionState } from "@/lib/portal/session";
import { resolveStudioSmsName, studioSmsDisplayName } from "@/lib/sms/studio-display-name";

const PUBLIC_MANAGE_GENERIC_ERROR =
  "This manage link can't be used right now.";

function logInternal(event: string, detail: unknown) {
  try {
    console.error(
      JSON.stringify({
        event,
        detail,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    console.error(event, detail);
  }
}

async function resolveAppointmentIdFromToken(
  token: string,
): Promise<
  | { ok: true; appointment_id: string }
  | { ok: false; error: "expired" | "invalid" }
> {
  if (!token) return { ok: false, error: "invalid" };

  const admin = createAdminClient();
  const { data: byColumn } = await admin
    .from("appointments")
    .select("id")
    .eq("cancellation_token_hash", hashAppointmentToken(token))
    .maybeSingle();
  if (byColumn) {
    return { ok: true, appointment_id: byColumn.id };
  }

  const v = verifyCancellationToken(token);
  if (v.ok) return { ok: true, appointment_id: v.appointment_id };
  return { ok: false, error: v.error === "expired" ? "expired" : "invalid" };
}

export type ManageSummary = {
  studioName: string;
  studioDisplayName: string;
  studioTimezone: string;
  serviceName: string;
  startsAt: string;
  cancellationPolicyText: string | null;
  noShowPolicyText: string | null;
  freeConsultationWaitlistOnly: boolean;
  cancellationEnabled: boolean;
  rescheduleEnabled: boolean;
  portalHref: string | null;
};

export type FetchManageResult =
  | { ok: true; summary: ManageSummary }
  | { ok: false; code?: "manage_disabled"; error: string; studioDisplayName?: string };

export async function fetchAppointmentForManageAction(
  token: string,
): Promise<FetchManageResult> {
  const gate = await limitTokenRoute({
    routeClass: "cancel_view",
    token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const resolved = await resolveAppointmentIdFromToken(token);
  if (!resolved.ok) {
    return { ok: false, error: PUBLIC_MANAGE_GENERIC_ERROR };
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("appointments")
    .select(
      "id, status, starts_at, studio:studios(id, name, slug, timezone, cancellation_policy_text, no_show_policy_text), service:services(name, modality, price_cents)",
    )
    .eq("id", resolved.appointment_id)
    .maybeSingle();
  if (error) {
    logInternal("public_manage_fetch_error", {
      code: dbErrorCode(error),
    });
    return { ok: false, error: PUBLIC_MANAGE_GENERIC_ERROR };
  }
  if (!data) return { ok: false, error: PUBLIC_MANAGE_GENERIC_ERROR };

  type JoinedStudio = {
    id: string;
    name: string;
    slug: string | null;
    timezone: string;
    cancellation_policy_text: string | null;
    no_show_policy_text: string | null;
  };
  type JoinedService = {
    name: string;
    modality: string | null;
    price_cents: number | null;
  };
  type Joined = {
    id: string;
    status: string;
    starts_at: string;
    studio: JoinedStudio | JoinedStudio[] | null;
    service: JoinedService | JoinedService[] | null;
  };
  const row = data as unknown as Joined;

  const startsAtMs = new Date(row.starts_at).getTime();
  const isManageable =
    row.status === "confirmed" &&
    Number.isFinite(startsAtMs) &&
    startsAtMs > Date.now();
  if (!isManageable) {
    return { ok: false, error: PUBLIC_MANAGE_GENERIC_ERROR };
  }

  const pick = <T,>(v: T | T[] | null): T | null =>
    Array.isArray(v) ? (v[0] ?? null) : v;
  const studio = pick(row.studio);
  const service = pick(row.service);

  const policyRead = await loadClientSelfServicePolicy(admin, studio?.id);
  if (!policyRead.ok) {
    return { ok: false, error: PUBLIC_MANAGE_GENERIC_ERROR };
  }
  const policy = policyRead.policy;
  const studioDisplayName = studio ? await resolveStudioSmsName(admin, { id: studio.id, name: studio.name }) : studioSmsDisplayName(null);
  if (!clientManagePageAllowed(policy)) {
    return {
      ok: false,
      code: "manage_disabled",
      error: clientManageDisabledMessage(studio?.name ?? null),
      studioDisplayName,
    };
  }

  return {
    ok: true,
    summary: {
      studioName: studio?.name ?? "studio",
      studioDisplayName,
      studioTimezone: studio?.timezone ?? "UTC",
      serviceName: service?.name ?? "Appointment",
      startsAt: row.starts_at,
      cancellationPolicyText: studio?.cancellation_policy_text ?? null,
      noShowPolicyText: studio?.no_show_policy_text ?? null,
      freeConsultationWaitlistOnly: isFreeConsultWaitlistOnlyReschedule({
        studioSlug: studio?.slug ?? null,
        service,
      }),
      cancellationEnabled: policy.cancellation,
      rescheduleEnabled: policy.reschedule,
      portalHref: portalLinkForAppointment(token, policy.portal),
    },
  };
}

export type ManagePortalEntry =
  | { kind: "render"; arrival: string; studio: { slug: string; name: string } }
  | { kind: "sign_in" | "switch"; studio: { slug: string; name: string } }
  | { kind: "unavailable" };

// Security: decided against the session at the moment the link is opened; returns no client or studio id.
export async function portalEntryForManageToken(token: string): Promise<ManagePortalEntry> {
  const gate = await limitTokenRoute({
    routeClass: "cancel_view",
    token,
    headers: await headers(),
  });
  if (!gate.allowed) return { kind: "unavailable" };

  const resolved = await resolveAppointmentIdFromToken(token);
  if (!resolved.ok) return { kind: "unavailable" };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("appointments")
    .select("studio_id, client_id, studio:studios(id, slug, name)")
    .eq("id", resolved.appointment_id)
    .maybeSingle();
  if (error) {
    logInternal("public_manage_portal_entry_error", { code: dbErrorCode(error) });
    return { kind: "unavailable" };
  }
  if (!data) return { kind: "unavailable" };

  type JoinedStudio = { id: string; slug: string | null; name: string };
  const row = data as unknown as {
    studio_id: string;
    client_id: string;
    studio: JoinedStudio | JoinedStudio[] | null;
  };
  const studio = Array.isArray(row.studio) ? (row.studio[0] ?? null) : row.studio;
  if (!studio?.slug) return { kind: "unavailable" };

  const policyRead = await loadClientSelfServicePolicy(admin, studio.id);
  if (!policyRead.ok || !policyRead.policy.portal) return { kind: "unavailable" };

  const state = await getCurrentPortalSessionState({ recordVisit: false });
  const decision = decidePortalAccess(
    state,
    { studioId: row.studio_id, clientId: row.client_id, studioSlug: studio.slug },
  );
  if (decision.kind === "render") {
    if (state.kind !== "active") return { kind: "unavailable" };
    return { kind: "render", arrival: appointmentReturn(state.session), studio: { slug: studio.slug, name: studio.name } };
  }
  return { kind: decision.kind, studio: { slug: studio.slug, name: studio.name } };
}
