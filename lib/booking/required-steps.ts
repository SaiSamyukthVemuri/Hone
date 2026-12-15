import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";
import { INTAKE_CONSENT_RESPONSES } from "@/lib/intake/consent-forms";
import { dbErrorCode } from "@/lib/logging/error-class";
import {
  pendingBookingSteps,
  type BookingConsentTemplate,
  type BookingStepsInput,
  type PendingBookingSteps,
} from "@/lib/booking/required-steps-rules";

export type BookingStepsResult = { ok: true; steps: PendingBookingSteps } | { ok: false };

function log(event: string, error: unknown) {
  console.error(JSON.stringify({ event, code: dbErrorCode(error), timestamp: new Date().toISOString() }));
}

export async function loadPendingBookingSteps(studioId: string, clientId: string): Promise<BookingStepsResult> {
  const admin = createAdminClient();
  const [templates, signatures, intake] = await Promise.all([
    admin
      .from("consent_form_templates")
      .select("id, title, description, body, form_type, version")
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
  ]);
  if (templates.error) { log("booking_steps_templates_failed", templates.error); return { ok: false }; }
  if (signatures.error) { log("booking_steps_signatures_failed", signatures.error); return { ok: false }; }
  if (intake.error) { log("booking_steps_intake_failed", intake.error); return { ok: false }; }

  const responses = (intake.data?.responses ?? null) as Record<string, unknown> | null;
  const record = responses?.[INTAKE_CONSENT_RESPONSES.id] as
    | { forms?: Array<{ template_id?: unknown; template_hash?: unknown; response?: unknown }> }
    | undefined;

  const input: BookingStepsInput = {
    intakeSubmitted: intake.data != null,
    templates: ((templates.data ?? []) as Array<Omit<BookingConsentTemplate, "templateHash">>).map((t) => ({
      ...t,
      templateHash: buildConsentTemplateSnapshot({ title: t.title, body: t.body, version: t.version }).templateHash,
    })),
    signatures: (signatures.data ?? []) as BookingStepsInput["signatures"],
    intakeConsents: (record?.forms ?? []).flatMap((f) =>
      typeof f.template_id === "string" && typeof f.template_hash === "string" && typeof f.response === "string"
        ? [{ template_id: f.template_id, template_hash: f.template_hash, response: f.response }]
        : [],
    ),
  };
  return { ok: true, steps: pendingBookingSteps(input) };
}
