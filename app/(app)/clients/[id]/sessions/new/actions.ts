"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  mapSessionCommandError,
  GENERIC_SESSION_COMMAND_ERROR,
} from "@/lib/sessions/session-command-errors";
import {
  ASSIGNED_ELSEWHERE_RAISED,
  classifyAppointmentForStart,
  sessionStartBillingPausedHref,
  sessionStartRefusalHref,
  type StartAppointmentLookup,
} from "@/lib/sessions/session-start-refusal";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type { Modality } from "@/lib/types/database";
import { captureServerEvent } from "@/lib/analytics/server";
import { startPerfSpan, timed } from "@/lib/observability/perf-timing";
import { dbErrorCode } from "@/lib/logging/error-class";
import { isBillingLockError } from "@/lib/subscriptions/lock-message";

const COALESCE_MINUTES = 90;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type LinkedChartRow = { id: string; started_at: string | null; deleted_at: string | null };

function liveLinkedChart(rows: LinkedChartRow[] | null | undefined): string | null {
  const live = (rows ?? []).filter((r) => r.deleted_at == null);
  live.sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
  return live[0]?.id ?? null;
}

export async function startSessionAction(formData: FormData): Promise<void> {
  const clientId = formData.get("client_id");
  const modality = formData.get("modality");
  const appointmentIdRaw = formData.get("appointment_id");

  if (typeof clientId !== "string" || !clientId) {
    throw new Error("Missing client id.");
  }
  if (modality !== "electrolysis" && modality !== "laser") {
    throw new Error("Invalid modality.");
  }

  const { practitioner, studio } = await timed("session-start.identity", () =>
    getCurrentPractitionerWithStudio(),
  );
  const supabase = await createClient();

  let appointmentId: string | null = null;
  if (typeof appointmentIdRaw === "string" && appointmentIdRaw.length > 0) {
    if (!UUID_RE.test(appointmentIdRaw)) {
      redirect(sessionStartRefusalHref(clientId, appointmentIdRaw, "appointment_missing"));
    }
    const { data: appt, error: apptErr } = await timed(
      "session-start.lineage",
      async () =>
        await supabase
          .from("appointments")
          .select("id, studio_id, client_id, practitioner_id, status, ends_at, sessions(id, started_at, deleted_at)")
          .eq("id", appointmentIdRaw)
          .maybeSingle(),
    );
    if (apptErr) {
      throw new Error(`Failed to verify appointment: ${dbErrorCode(apptErr)}`);
    }
    const decided = classifyAppointmentForStart(appt as StartAppointmentLookup | null, { studioId: studio.id, clientId, practitionerId: practitioner.id });
    if (decided.refusal) {
      redirect(sessionStartRefusalHref(clientId, appointmentIdRaw, decided.refusal));
    }
    if (!appt) throw new Error("unreachable: a missing appointment was refused above");
    appointmentId = appt.id;
    // Constraint: one chart per visit, or a second chart could take a second card payment.
    const linkedChart = liveLinkedChart((appt as { sessions?: LinkedChartRow[] | null }).sessions);
    if (linkedChart) redirect(`/clients/${encodeURIComponent(clientId)}/sessions/${encodeURIComponent(linkedChart)}`);
  }

  const { sessionId, reusedExisting } = await timed("session-start.confirmation", async () => {
    const rpcSpan = startPerfSpan("session-start.rpc");
    let { data: startRows, error: startErr } = await supabase.rpc("start_session", {
      p_client_id: clientId,
      p_modality: modality as Modality,
      p_appointment_id: appointmentId,
      p_coalesce_minutes: COALESCE_MINUTES,
      p_studio_id: studio.id,
    });

    if (startErr?.code === "PGRST202") {
      console.error(
        JSON.stringify({
          event: "start_session_studio_aware_signature_missing",
          errorClass: "PGRST202",
          modality,
          hadAppointmentContext: appointmentId !== null,
          at: new Date().toISOString(),
        }),
      );
      ({ data: startRows, error: startErr } = await supabase.rpc("start_session", {
        p_client_id: clientId,
        p_modality: modality as Modality,
        p_appointment_id: appointmentId,
        p_coalesce_minutes: COALESCE_MINUTES,
      }));
    }
    rpcSpan.end();

    if (startErr) {
      if (isBillingLockError(startErr)) redirect(sessionStartBillingPausedHref(clientId, appointmentId));
      if (appointmentId && mapSessionCommandError(startErr) === ASSIGNED_ELSEWHERE_RAISED) {
        redirect(sessionStartRefusalHref(clientId, appointmentId, "assigned_elsewhere"));
      }
      throw new Error(`Failed to start session: ${mapSessionCommandError(startErr)}`);
    }
    const started = Array.isArray(startRows)
      ? (startRows[0] as { session_id?: string; reused?: boolean } | undefined)
      : (startRows as { session_id?: string; reused?: boolean } | null);
    if (!started?.session_id) {
      throw new Error(`Failed to start session: ${GENERIC_SESSION_COMMAND_ERROR}`);
    }
    const sessionId: string = started.session_id;
    const reusedExisting = started.reused === true;

    if (appointmentId) {
      const { data: linkedSession, error: linkError } = await supabase
        .from("sessions")
        .select("appointment_id")
        .eq("id", sessionId)
        .eq("studio_id", studio.id)
        .eq("client_id", clientId)
        .maybeSingle();
      if (linkError || !linkedSession || linkedSession.appointment_id !== appointmentId) {
        throw new Error("The chart could not be linked to this appointment. Refresh the appointment and try again.");
      }
    }

    return { ok: true, sessionId, reusedExisting };
  });

  if (appointmentId) {
    revalidatePath(`/calendar/${appointmentId}`);
  }

  captureServerEvent("session_started", { is_new_session: !reusedExisting });

  const revalidateSpan = startPerfSpan("session-start.revalidate");
  revalidatePath(`/clients/${clientId}`);
  revalidatePath("/dashboard");
  revalidateSpan.end();
  redirect(`/clients/${clientId}/sessions/${sessionId}`);
}
