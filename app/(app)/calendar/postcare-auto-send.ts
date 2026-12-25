import { sendPostcareToClient } from "@/lib/email/send-appointment";
import { clientFacingPractitionerName } from "@/lib/email/client-facing-practitioner-name";
import { timed } from "@/lib/observability/perf-timing";
import type { Studio } from "@/lib/types/database";
import { thrownErrorClass } from "@/lib/logging/error-class";
import { loadAftercareOverrides, NO_AFTERCARE_OVERRIDES, resolveVisitAftercare } from "@/lib/postcare/visit-aftercare";

export type PostcareAutoOutcome =
  | "sent"
  | "failed"
  | "settle_failed"
  | "not_claimed"
  | "skipped_mode"
  | "skipped_not_completed"
  | "skipped_consultation"
  | "skipped_no_email"
  | "skipped_no_aftercare"
  | "load_error"
  | "threw";

export function shouldAutoSendPostcare(a: {
  deliveryMode: string | null | undefined;
  status: string | null | undefined;
  serviceModality: string | null | undefined;
  clientEmail: string | null | undefined;
  aftercareText: string | null | undefined;
}): { ok: true } | { ok: false; reason: PostcareAutoOutcome } {
  if (a.deliveryMode !== "auto_on_complete") return { ok: false, reason: "skipped_mode" };
  if (a.status !== "completed") return { ok: false, reason: "skipped_not_completed" };
  if (a.serviceModality === "consultation")
    return { ok: false, reason: "skipped_consultation" };
  if (!a.clientEmail || a.clientEmail.trim().length === 0)
    return { ok: false, reason: "skipped_no_email" };
  if (!a.aftercareText || a.aftercareText.trim().length === 0)
    return { ok: false, reason: "skipped_no_aftercare" };
  return { ok: true };
}

function pickOne<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

function logOutcome(appointmentId: string, outcome: PostcareAutoOutcome): PostcareAutoOutcome {
  console.log(
    JSON.stringify({
      event: "postcare_auto_send",
      appointmentId,
      outcome,
      timestamp: new Date().toISOString(),
    }),
  );
  return outcome;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminLike = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any };

type StudioPostcareRow = {
  id: string;
  name: string;
  owner_email: string;
  timezone: string;
  postcare_delivery_mode: string | null;
  postcare_aftercare_text: string | null;
  postcare_warning_signs_text: string | null;
  postcare_product_recommendations_text: string | null;
  postcare_review_url: string | null;
  postcare_review_prompt_text: string | null;
  postcare_contact_email: string | null;
};

export async function autoSendPostcareOnComplete(
  appointmentId: string,
  studioId: string,
  actorPractitionerId: string,
  deps?: {
    admin?: AdminLike;
    sendPostcare?: typeof sendPostcareToClient;
  },
): Promise<PostcareAutoOutcome> {
  try {
    let admin = deps?.admin;
    if (!admin) {
      const { createAdminClient } = await import("@/lib/supabase/admin-server");
      admin = createAdminClient() as unknown as AdminLike;
    }
    const send = deps?.sendPostcare ?? sendPostcareToClient;

    const { data: appt, error: loadErr } = await admin
      .from("appointments")
      .select(
        "id, status, starts_at, postcare_email_sent_at, postcare_email_send_attempts, client:clients(name, email), service:services(name, modality), studio:studios(id, name, owner_email, timezone, postcare_delivery_mode, postcare_aftercare_text, postcare_warning_signs_text, postcare_product_recommendations_text, postcare_review_url, postcare_review_prompt_text, postcare_contact_email), practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name)",
      )
      .eq("id", appointmentId)
      .eq("studio_id", studioId)
      .maybeSingle();
    if (loadErr || !appt) return logOutcome(appointmentId, "load_error");

    const client = pickOne(appt.client as { name: string | null; email: string | null } | null);
    const service = pickOne(appt.service as { name: string | null; modality: string | null } | null);
    const studio = pickOne(appt.studio as StudioPostcareRow | null);
    const performer = pickOne(appt.practitioner as { display_name: string | null } | null);
    if (!studio) return logOutcome(appointmentId, "load_error");

    const loaded = await loadAftercareOverrides(admin, appointmentId, studioId);
    const resolved = resolveVisitAftercare(
      {
        aftercareText: studio.postcare_aftercare_text as string | null | undefined,
        deliveryMode: studio.postcare_delivery_mode as string | null | undefined,
      },
      loaded.ok ? loaded.overrides : NO_AFTERCARE_OVERRIDES,
    );

    const gate = shouldAutoSendPostcare({
      deliveryMode: resolved.deliveryMode,
      status: appt.status as string | null | undefined,
      serviceModality: service?.modality,
      clientEmail: client?.email,
      aftercareText: resolved.aftercareText,
    });
    if (!gate.ok) return logOutcome(appointmentId, loaded.ok ? gate.reason : "load_error");

    const { data: claimRows, error: claimErr } = await admin.rpc(
      "claim_postcare_send",
      {
        p_appointment_id: appointmentId,
        p_studio_id: studioId,
        p_actor_practitioner_id: actorPractitionerId,
        p_is_resend: false,
      },
    );
    const claim = (Array.isArray(claimRows) ? claimRows[0] : claimRows) as
      | { result: string; claimed_at: string | null }
      | null
      | undefined;
    if (claimErr || !claim || claim.result !== "claimed" || !claim.claimed_at) {
      return logOutcome(appointmentId, "not_claimed");
    }
    const claimToken = claim.claimed_at;

    const current = await loadAftercareOverrides(admin, appointmentId, studioId);
    if (!current.ok) {
      // Constraint: recorded as a failed send, so the visit shows it and staff can send it.
      await admin.rpc("settle_postcare_send", {
        p_appointment_id: appointmentId,
        p_studio_id: studioId,
        p_claimed_at: claimToken,
        p_success: false,
        p_retryable: true,
      });
      return logOutcome(appointmentId, "load_error");
    }
    const settled = resolveVisitAftercare(
      {
        aftercareText: studio.postcare_aftercare_text as string | null | undefined,
        deliveryMode: studio.postcare_delivery_mode as string | null | undefined,
      },
      current.overrides,
    );
    const recheck = shouldAutoSendPostcare({
      deliveryMode: settled.deliveryMode,
      status: appt.status as string | null | undefined,
      serviceModality: service?.modality,
      clientEmail: client?.email,
      aftercareText: settled.aftercareText,
    });
    if (!recheck.ok) {
      await admin.rpc("release_postcare_claim", {
        p_appointment_id: appointmentId,
        p_studio_id: studioId,
        p_claimed_at: claimToken,
      });
      return logOutcome(appointmentId, recheck.reason);
    }

    const result = await timed("session-start.postcare", () =>
      send({
        appointmentId,
        clientName: client?.name ?? "",
        clientEmail: client!.email as string,
        studio: studio as unknown as Studio,
        practitionerName: clientFacingPractitionerName(performer),
        serviceName: service?.name ?? null,
        startsAt: appt.starts_at ? new Date(appt.starts_at as string) : null,
        aftercareText: settled.aftercareText ?? null,
        warningSignsText: (studio.postcare_warning_signs_text as string | null) ?? null,
        productRecommendationsText:
          (studio.postcare_product_recommendations_text as string | null) ?? null,
        reviewUrl: (studio.postcare_review_url as string | null) ?? null,
        reviewPromptText:
          (studio.postcare_review_prompt_text as string | null) ?? null,
      }),
    );

    if (!result.ok) {
      const { data: fRows, error: fErr } = await admin.rpc("settle_postcare_send", {
        p_appointment_id: appointmentId,
        p_studio_id: studioId,
        p_claimed_at: claimToken,
        p_success: false,
        p_retryable: result.retryable ?? false,
      });
      const fSettled = (Array.isArray(fRows) ? fRows[0] : fRows) as
        | { result: string }
        | null
        | undefined;
      if (fErr || fSettled?.result !== "settled") {
        return logOutcome(appointmentId, "settle_failed");
      }
      return logOutcome(appointmentId, "failed");
    }

    const { data: sRows, error: sErr } = await admin.rpc("settle_postcare_send", {
      p_appointment_id: appointmentId,
      p_studio_id: studioId,
      p_claimed_at: claimToken,
      p_success: true,
      p_retryable: false,
    });
    const sSettled = (Array.isArray(sRows) ? sRows[0] : sRows) as
      | { result: string }
      | null
      | undefined;
    if (sErr || sSettled?.result !== "settled") {
      return logOutcome(appointmentId, "settle_failed");
    }
    return logOutcome(appointmentId, "sent");
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "postcare_auto_send_threw",
        appointmentId,
        errorClass: thrownErrorClass(err),
        timestamp: new Date().toISOString(),
      }),
    );
    return "threw";
  }
}
