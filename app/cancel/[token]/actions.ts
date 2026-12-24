"use server";

import { safeLog } from "@/lib/logging/safe-log";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { verifyCancellationToken } from "@/lib/booking/tokens";
import { hashAppointmentToken } from "@/lib/booking/appointment-token";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { sendCancellationEmail } from "@/lib/email/send-appointment";
import { sendClientSelfCancelConfirmation } from "@/lib/email/client-cancel-confirmation";
import { recordAppointmentCancelNotifications } from "@/lib/notifications/appointment-cancel-notification";
import { limitTokenRoute, RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import {
  CANCELLATION_NOTE_MAX_LENGTH,
  getCancellationReasonLabel,
  isCancellationReasonValue,
  type CancellationReasonValue,
} from "@/lib/booking/cancellation-reasons";
import { isFreeConsultWaitlistOnlyReschedule } from "@/lib/booking/free-consult-reschedule-policy";
import { clientCancellationDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { loadClientSelfServicePolicy } from "@/lib/booking/client-self-service-policy-store";
import { portalLinkForAppointment } from "@/lib/portal/return-link";
import { loadAppointmentSelfServiceGate } from "@/lib/booking/client-self-service-gate";

const POLICY_ACK_REQUIRED_ERROR =
  "Please review and acknowledge the appointment policies before cancelling.";

const NOTE_TOO_LONG_ERROR =
  "Your note is too long. Please keep it under " +
  CANCELLATION_NOTE_MAX_LENGTH +
  " characters.";
const INVALID_REASON_ERROR =
  "Please pick one of the suggested reasons or leave the field blank.";

const POLICY_CHANGED_ERROR =
  "The studio's appointment policies changed while you were on this page. Please refresh, review them again, and confirm.";

const PUBLIC_CANCEL_GENERIC_ERROR =
  "This cancellation link is no longer valid. Please contact the studio if you need assistance.";

type PublicCancelDiagnostic =
  | "public_cancel_command_unavailable"
  | "public_cancel_rpc_error"
  | "public_cancel_rpc_empty"
  | "public_cancel_fetch_error";

function logInternal(event: PublicCancelDiagnostic) {
  try {
    safeLog.error(JSON.stringify({ event, timestamp: new Date().toISOString() }));
  } catch { }
}

async function resolveAppointmentIdFromToken(
  token: string,
): Promise<
  | { ok: true; appointment_id: string; column_token: string | null }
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
    return { ok: true, appointment_id: byColumn.id, column_token: token };
  }

  const v = verifyCancellationToken(token);
  if (v.ok) return { ok: true, appointment_id: v.appointment_id, column_token: null };
  return { ok: false, error: v.error === "expired" ? "expired" : "invalid" };
}

export type PublicCancelResult =
  | { ok: true; notification?: "unconfirmed" }
  | { ok: false; code?: "policy_changed" | "cancellation_disabled"; error: string };

export async function publicCancelAppointmentAction(
  formData: FormData,
): Promise<PublicCancelResult> {
  const token = strOrEmpty(formData.get("token"));
  const rawReason = strOrNull(formData.get("reason"));
  const rawNote = strOrEmpty(formData.get("note"));
  const rawFollowUpAllowed = strOrEmpty(formData.get("follow_up_allowed"));
  const acknowledged = strOrEmpty(formData.get("acknowledged_policy"));
  const presentedPolicyHash = strOrEmpty(formData.get("presented_policy_hash"));
  if (!token) {
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }

  let reasonValue: CancellationReasonValue | null = null;
  let reasonLabel: string | null = null;
  if (rawReason !== null) {
    if (!isCancellationReasonValue(rawReason)) {
      return { ok: false, error: INVALID_REASON_ERROR };
    }
    reasonValue = rawReason;
    reasonLabel = getCancellationReasonLabel(rawReason);
  }
  if (rawNote.length > CANCELLATION_NOTE_MAX_LENGTH) {
    return { ok: false, error: NOTE_TOO_LONG_ERROR };
  }
  const noteValue = rawNote.length > 0 ? rawNote : null;
  const followUpAllowed = rawFollowUpAllowed === "true";

  const gate = await limitTokenRoute({
    routeClass: "cancel_submit",
    token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const resolved = await resolveAppointmentIdFromToken(token);
  if (!resolved.ok) {
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }

  const admin = createAdminClient();

  const selfService = await loadAppointmentSelfServiceGate(admin, resolved.appointment_id);
  if (!selfService.ok) {
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }
  if (!selfService.policy.cancellation) {
    return selfService.live
      ? {
          ok: false,
          code: "cancellation_disabled",
          error: clientCancellationDisabledMessage(selfService.studioName),
        }
      : { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }

  let rpcToken = resolved.column_token
    ? hashAppointmentToken(resolved.column_token)
    : null;
  if (!rpcToken) {
    const { data: row } = await admin
      .from("appointments")
      .select("cancellation_token_hash")
      .eq("id", resolved.appointment_id)
      .maybeSingle();
    if (!row?.cancellation_token_hash) {
      return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
    }
    rpcToken = row.cancellation_token_hash;
  }

  const { data: rpcRows, error: rpcErr } = await admin.rpc(
    "public_cancel_appointment_with_token",
    {
      p_token: rpcToken,
      p_reason: reasonValue,
      p_reason_label: reasonLabel,
      p_note: noteValue,
      p_follow_up_allowed: followUpAllowed,
      p_acknowledged_policy: acknowledged === "true",
      p_presented_policy_hash: presentedPolicyHash,
    },
  );

  if (rpcErr?.code === "PGRST202") {
    logInternal("public_cancel_command_unavailable");
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }

  if (rpcErr) {
    logInternal("public_cancel_rpc_error");
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }
  const outcome = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
  if (!outcome) {
    logInternal("public_cancel_rpc_empty");
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }
  if (outcome.result === "policy_changed") {
    return { ok: false, code: "policy_changed", error: POLICY_CHANGED_ERROR };
  }
  if (outcome.result === "ack_required") {
    return { ok: false, error: POLICY_ACK_REQUIRED_ERROR };
  }
  if (outcome.result === "cancellation_disabled") {
    return {
      ok: false,
      code: "cancellation_disabled",
      error: clientCancellationDisabledMessage(selfService.studioName),
    };
  }
  if (outcome.result !== "cancelled") {
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }

  await recordAppointmentCancelNotifications(admin, {
    appointmentId: resolved.appointment_id,
    studioId: outcome.studio_id ?? null,
    reasonLabel,
    actorPractitionerId: null,
  });
  let notificationUnconfirmed = true;
  let notificationStudioId: string | null = outcome.studio_id ?? null;
  let clientConfirmation: Omit<Parameters<typeof sendClientSelfCancelConfirmation>[0], "admin"> | null = null;
  try {
    const { data: apptRaw } = await admin
      .from("appointments")
      .select(
        "studio_id, client_id, practitioner_id, starts_at, duration_minutes, cancelled_at, service:services(name), studio:studios(*), client:clients(name)",
      )
      .eq("id", resolved.appointment_id)
      .maybeSingle();
    type CancelAppt = {
      studio_id: string;
      client_id: string;
      practitioner_id: string | null;
      starts_at: string;
      duration_minutes: number;
      cancelled_at?: string | null;
      service: { name: string } | { name: string }[] | null;
      studio: import("@/lib/types/database").Studio | import("@/lib/types/database").Studio[] | null;
      client: { name: string } | { name: string }[] | null;
    };
    const apptRow = apptRaw as CancelAppt | null;
    if (apptRow) {
      notificationStudioId = apptRow.studio_id;
      const pickOne = <T,>(v: T | T[] | null): T | null =>
        Array.isArray(v) ? (v[0] ?? null) : v;
      const apptStudio = pickOne(apptRow.studio);
      const apptService = pickOne(apptRow.service);
      const apptClient = pickOne(apptRow.client);
      if (apptStudio && apptRow.client_id) {
        clientConfirmation = {
          appointmentId: resolved.appointment_id,
          clientId: apptRow.client_id,
          cancelledAt: apptRow.cancelled_at ?? null,
          studio: apptStudio,
          serviceName: apptService?.name ?? "Appointment",
          durationMinutes: apptRow.duration_minutes,
          startsAt: new Date(apptRow.starts_at),
        };
      }

      const { data: owners, error: ownersError } = await admin
        .from("practitioners")
        .select("display_name, email")
        .eq("studio_id", apptRow.studio_id)
        .eq("active", true)
        .eq("role", "owner");
      if (ownersError || !Array.isArray(owners)) {
        notificationUnconfirmed = true;
      } else if (apptStudio) {
        const seen = new Set<string>();
        let anyRefused = false;
        let anyAccepted = false;
        for (const owner of owners) {
          const to = typeof owner.email === "string" ? owner.email.trim() : "";
          if (!to || seen.has(to.toLowerCase())) continue;
          seen.add(to.toLowerCase());
          const sent = await sendCancellationEmail({
            nameReader: admin,
            appointmentId: resolved.appointment_id,
            to,
            recipientName: owner.display_name?.trim() || to,
            clientName: apptClient?.name ?? null,
            actorName: apptClient?.name ?? null,
            actorRole: "client",
            studio: apptStudio,
            serviceName: apptService?.name ?? "Appointment",
            durationMinutes: apptRow.duration_minutes,
            startsAt: new Date(apptRow.starts_at),
            reason: reasonLabel,
            isClient: false,
          });
          if (sent.ok) anyAccepted = true;
          else anyRefused = true;
        }
        notificationUnconfirmed = anyRefused || !anyAccepted;
      }
    }
  } catch {
    notificationUnconfirmed = true;
  }
  if (notificationUnconfirmed) {
    try {
      await recordOpsAlert({
        severity: "warning",
        event: "cancellation_email_unconfirmed",
        message: "Appointment cancelled; studio owner email notification was not confirmed. Review notification status before contacting the studio.",
        studioId: notificationStudioId,
        appointmentId: resolved.appointment_id,
        route: "/cancel/[token]",
        safeDetails: { notification_type: "cancellation", recipient_role: "owner", outcome: "unconfirmed" },
      });
    } catch {
      try {
        safeLog.error(JSON.stringify({ event: "cancellation_notification_alert_unavailable", timestamp: new Date().toISOString() }));
      } catch {
      }
    }
  }

  if (clientConfirmation) {
    let clientEmailFailure: "refused" | "unconfirmed" | "exception" | null = null;
    try {
      const sent = await sendClientSelfCancelConfirmation({ admin, ...clientConfirmation });
      if (sent === "refused" || sent === "unconfirmed") {
        clientEmailFailure = sent;
        safeLog.error(JSON.stringify({ event: "client_cancel_confirmation_email_" + sent, timestamp: new Date().toISOString() }));
      }
    } catch {
      clientEmailFailure = "exception";
      try {
        safeLog.error(JSON.stringify({ event: "client_cancel_confirmation_email_failed", timestamp: new Date().toISOString() }));
      } catch {
      }
    }
    if (clientEmailFailure) {
      try {
        await recordOpsAlert({
          severity: "warning",
          event: "client_cancel_confirmation_unconfirmed",
          message: "A client cancelled their appointment, but their confirmation email was not confirmed.",
          studioId: clientConfirmation.studio.id,
          appointmentId: resolved.appointment_id,
          route: "/cancel/[token]",
          safeDetails: { channel: "email", recipient_role: "client", outcome: clientEmailFailure },
        });
      } catch {
      }
    }
  }

  return notificationUnconfirmed ? { ok: true, notification: "unconfirmed" } : { ok: true };
}

export type AppointmentSummary = {
  studioName: string;
  studioTimezone: string;
  serviceName: string;
  startsAt: string;
  cancellationPolicyText: string | null;
  noShowPolicyText: string | null;
  freeConsultationWaitlistOnly: boolean;
  waitlistBookingSlug: string | null;
  rescheduleEnabled: boolean;
  portalHref: string | null;
};

export async function fetchAppointmentForCancelAction(
  token: string,
): Promise<
  | { ok: true; summary: AppointmentSummary }
  | { ok: false; code?: "cancellation_disabled"; error: string }
> {
  const gate = await limitTokenRoute({
    routeClass: "cancel_view",
    token,
    headers: await headers(),
  });
  if (!gate.allowed) return { ok: false, error: RATE_LIMIT_MESSAGE };

  const resolved = await resolveAppointmentIdFromToken(token);
  if (!resolved.ok) {
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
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
    logInternal("public_cancel_fetch_error");
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }
  if (!data) return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };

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
  const isCancellable =
    row.status === "confirmed"
    && Number.isFinite(startsAtMs)
    && startsAtMs > Date.now();
  if (!isCancellable) {
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }

  const pick = <T>(v: T | T[] | null): T | null =>
    Array.isArray(v) ? (v[0] ?? null) : v;
  const studio = pick(row.studio);
  const service = pick(row.service);

  const policyRead = await loadClientSelfServicePolicy(admin, studio?.id);
  if (!policyRead.ok) {
    return { ok: false, error: PUBLIC_CANCEL_GENERIC_ERROR };
  }
  if (!policyRead.policy.cancellation) {
    return {
      ok: false,
      code: "cancellation_disabled",
      error: clientCancellationDisabledMessage(studio?.name ?? null),
    };
  }

  const freeConsultationWaitlistOnly = isFreeConsultWaitlistOnlyReschedule({
    studioSlug: studio?.slug ?? null,
    service,
  });

  return {
    ok: true,
    summary: {
      studioName: studio?.name ?? "studio",
      studioTimezone: studio?.timezone ?? "UTC",
      serviceName: service?.name ?? "Appointment",
      startsAt: row.starts_at,
      cancellationPolicyText: studio?.cancellation_policy_text ?? null,
      noShowPolicyText: studio?.no_show_policy_text ?? null,
      freeConsultationWaitlistOnly,
      waitlistBookingSlug: freeConsultationWaitlistOnly
        ? (studio?.slug ?? null)
        : null,
      rescheduleEnabled: policyRead.policy.reschedule,
      portalHref: portalLinkForAppointment(token, policyRead.policy.portal),
    },
  };
}

function strOrEmpty(v: FormDataEntryValue | null): string {
  return typeof v === "string" ? v.trim() : "";
}
function strOrNull(v: FormDataEntryValue | null): string | null {
  const s = strOrEmpty(v);
  return s.length === 0 ? null : s;
}
