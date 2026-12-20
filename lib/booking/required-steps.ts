import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";
import { intakeConsentAcceptances } from "@/lib/consent/outstanding-forms";
import { dbErrorCode } from "@/lib/logging/error-class";
import {
  pendingBookingSteps,
  type BookingConsentTemplate,
  type BookingStepsInput,
  type PendingBookingSteps,
} from "@/lib/booking/required-steps-rules";
import { parseBookingIntakePolicy } from "@/lib/booking/card-slot-contract";

export type BookingStepsResult = { ok: true; steps: PendingBookingSteps } | { ok: false };

function log(event: string, error: unknown) {
  console.error(JSON.stringify({ event, code: dbErrorCode(error), timestamp: new Date().toISOString() }));
}

export async function loadPendingBookingSteps(studioId: string, clientId: string): Promise<BookingStepsResult> {
  const admin = createAdminClient();
  const [templates, signatures, intake, studio, client] = await Promise.all([
    admin
      .from("consent_form_templates")
      .select("id, title, description, body, form_type, version, booking_requirement")
      .eq("studio_id", studioId)
      .eq("is_live", true)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
    admin
      .from("client_consent_signatures")
      .select("template_id, template_hash, response")
      .eq("studio_id", studioId)
      .eq("client_id", clientId),
    admin
      .from("client_intake_forms")
      .select("responses")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .in("status", ["submitted", "reviewed"])
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin.from("studios").select("booking_intake_policy, booking_all_card_mode").eq("id", studioId).maybeSingle(),
    admin.from("clients").select("awaiting_first_booking").eq("id", clientId).eq("studio_id", studioId).maybeSingle(),
  ]);
  if (templates.error) { log("booking_steps_templates_failed", templates.error); return { ok: false }; }
  if (signatures.error) { log("booking_steps_signatures_failed", signatures.error); return { ok: false }; }
  if (intake.error) { log("booking_steps_intake_failed", intake.error); return { ok: false }; }
  if (studio.error) { log("booking_steps_studio_failed", studio.error); return { ok: false }; }
  if (client.error) { log("booking_steps_client_failed", client.error); return { ok: false }; }

  let cardPending = false;
  if (client.data?.awaiting_first_booking === true) {
    const card = await admin.rpc("booking_card_requirement_met", { p_studio_id: studioId, p_client_id: clientId, p_hold_id: null });
    if (card.error) { log("booking_steps_card_failed", card.error); return { ok: false }; }
    cardPending = card.data !== true;
  }

  if (!cardPending && studio.data?.booking_all_card_mode != null) {
    const saved = await admin.rpc("all_booking_card_ready", { p_studio_id: studioId, p_client_id: clientId });
    if (saved.error) { log("booking_saved_card_failed", saved.error); return { ok: false }; }
    cardPending = saved.data !== true;
  }

  const input: BookingStepsInput = {
    intakeSubmitted: intake.data != null,
    intakePolicy: parseBookingIntakePolicy(studio.data?.booking_intake_policy),
    cardPending,
    templates: ((templates.data ?? []) as Array<Omit<BookingConsentTemplate, "templateHash">>).map((t) => ({
      ...t,
      templateHash: buildConsentTemplateSnapshot({ title: t.title, body: t.body, version: t.version }).templateHash,
    })),
    signatures: (signatures.data ?? []) as BookingStepsInput["signatures"],
    intakeConsents: intakeConsentAcceptances(intake.data?.responses),
  };
  return { ok: true, steps: pendingBookingSteps(input) };
}
