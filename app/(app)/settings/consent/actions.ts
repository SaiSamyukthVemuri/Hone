"use server";

import { matchesSubmission, submissionId, SUBMISSION_CONFLICT, SUBMISSION_REQUIRED } from "@/lib/actions/submission";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type { ConsentTemplateFormType } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

const TITLE_MAX = 160;
const BODY_MAX = 20000;

const FORM_TYPES: ConsentTemplateFormType[] = [
  "general",
  "treatment_consent",
  "policy_acknowledgement",
  "card_authorization",
  "photo_consent",
];

function fdStr(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

export type ConsentTemplateResult =
  | { ok: true; templateId: string }
  | { ok: false; error: string };

function savedTemplate(templateId: string): ConsentTemplateResult {
  revalidatePath("/settings/consent");
  return { ok: true, templateId };
}

export async function createConsentTemplateAction(
  formData: FormData,
): Promise<ConsentTemplateResult> {
  const title = fdStr(formData, "title");
  const description = fdStr(formData, "description");
  const body = fdStr(formData, "body");
  const formTypeRaw = fdStr(formData, "form_type");

  if (title.length < 1) return { ok: false, error: "Title is required." };
  if (title.length > TITLE_MAX) {
    return { ok: false, error: `Title must be ${TITLE_MAX} characters or fewer.` };
  }
  if (body.length < 1) return { ok: false, error: "Body is required." };
  if (body.length > BODY_MAX) {
    return { ok: false, error: `Body must be ${BODY_MAX} characters or fewer.` };
  }
  const formType: ConsentTemplateFormType =
    (FORM_TYPES as string[]).includes(formTypeRaw)
      ? (formTypeRaw as ConsentTemplateFormType)
      : "general";

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return { ok: false, error: "Only studio owners can manage consent forms." };
  }

  const admin = createAdminClient();
  const id = submissionId(formData, "consent-template", studio.id, practitioner.id);
  if (!id) return SUBMISSION_REQUIRED;
  const { data: created, error } = await admin
    .from("consent_form_templates")
    .insert({
      id,
      studio_id: studio.id,
      title,
      description: description.length > 0 ? description : null,
      body,
      form_type: formType,
      status: "draft",
      is_live: false,
      created_by_practitioner_id: practitioner.id,
    })
    .select("id")
    .single();
  if (error?.code === "23505") {
    const { data: existing, error: lookupError } = await admin.from("consent_form_templates")
      .select("id, title, description, body, form_type").eq("id", id).eq("studio_id", studio.id)
      .eq("created_by_practitioner_id", practitioner.id).maybeSingle();
    if (!lookupError && existing && !matchesSubmission(existing, { title, description: description || null, body, form_type: formType })) return SUBMISSION_CONFLICT;
    if (!lookupError && existing) return savedTemplate(existing.id);
  }
  if (error || !created) {
    console.error(
      JSON.stringify({
        event: "consent_template_create_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't save the template. Please try again." };
  }

  return savedTemplate(created.id);
}

export async function updateConsentTemplateAction(
  formData: FormData,
): Promise<ConsentTemplateResult> {
  const id = fdStr(formData, "id");
  const title = fdStr(formData, "title");
  const description = fdStr(formData, "description");
  const body = fdStr(formData, "body");
  const formTypeRaw = fdStr(formData, "form_type");

  if (!id) return { ok: false, error: "Missing template id." };
  if (title.length < 1) return { ok: false, error: "Title is required." };
  if (title.length > TITLE_MAX) {
    return { ok: false, error: `Title must be ${TITLE_MAX} characters or fewer.` };
  }
  if (body.length < 1) return { ok: false, error: "Body is required." };
  if (body.length > BODY_MAX) {
    return { ok: false, error: `Body must be ${BODY_MAX} characters or fewer.` };
  }
  const formType: ConsentTemplateFormType =
    (FORM_TYPES as string[]).includes(formTypeRaw)
      ? (formTypeRaw as ConsentTemplateFormType)
      : "general";

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return { ok: false, error: "Only studio owners can manage consent forms." };
  }

  const admin = createAdminClient();

  const values = { title, description: description || null, body, form_type: formType };
  const changed = { ok: false, error: "Someone just edited this template. Reload to see their changes." } as const;
  const readTemplate = () => admin
    .from("consent_form_templates")
    .select("version, title, description, body, form_type")
    .eq("id", id)
    .eq("studio_id", studio.id)
    .maybeSingle();
  const { data: existing, error: readError } = await readTemplate();
  if (readError) return { ok: false, error: "Could not check the template. Reload and try again." };
  if (!existing) return { ok: false, error: "Template not found." };
  if (matchesSubmission(existing, values)) return savedTemplate(id);
  const expectedVersion = formData.get("expected_version");
  if (expectedVersion !== null && expectedVersion !== String(existing.version)) return changed;

  const { data: updated, error } = await admin
    .from("consent_form_templates")
    .update({ ...values, version: existing.version + 1 })
    .eq("id", id)
    .eq("studio_id", studio.id)
    .eq("version", existing.version)
    .select("id");
  if (!error && (updated ?? []).length === 0) {
    const { data: winner, error: checkError } = await readTemplate();
    if (checkError) return { ok: false, error: "Could not confirm the save. Reload to see the latest template." };
    if (!winner || !matchesSubmission(winner, values)) return changed;
  }
  if (error) {
    console.error(
      JSON.stringify({
        event: "consent_template_update_failed",
        code: dbErrorCode(error),
        templateId: id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't update the template." };
  }

  return savedTemplate(id);
}

export type ConsentTemplateStatusResult =
  | { ok: true }
  | { ok: false; error: string };

export async function setConsentTemplateStatusAction(
  formData: FormData,
): Promise<ConsentTemplateStatusResult> {
  const id = fdStr(formData, "id");
  const status = fdStr(formData, "status");
  if (!id) return { ok: false, error: "Missing template id." };
  if (!["draft", "active", "archived"].includes(status)) {
    return { ok: false, error: "Invalid status." };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return { ok: false, error: "Only studio owners can manage consent forms." };
  }

  const admin = createAdminClient();
  const update: { status: string; is_live?: boolean } = { status };
  if (status === "draft" || status === "archived") {
    update.is_live = false;
  }
  const { error } = await admin
    .from("consent_form_templates")
    .update(update)
    .eq("id", id)
    .eq("studio_id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "consent_template_status_failed",
        code: dbErrorCode(error),
        templateId: id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't update status." };
  }

  revalidatePath("/settings/consent");
  return { ok: true };
}

export type ConsentTemplateLiveResult =
  | { ok: true }
  | { ok: false; error: string };

export async function setConsentTemplateLiveAction(
  formData: FormData,
): Promise<ConsentTemplateLiveResult> {
  const id = fdStr(formData, "id");
  const isLiveRaw = fdStr(formData, "is_live");
  if (!id) return { ok: false, error: "Missing template id." };
  if (isLiveRaw !== "true" && isLiveRaw !== "false") {
    return { ok: false, error: "Invalid live state." };
  }
  const nextIsLive = isLiveRaw === "true";

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return { ok: false, error: "Only studio owners can manage consent forms." };
  }

  const admin = createAdminClient();
  const { data: existing, error: lookupErr } = await admin
    .from("consent_form_templates")
    .select("status")
    .eq("id", id)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (lookupErr || !existing) {
    return { ok: false, error: "Template not found." };
  }
  if (nextIsLive && existing.status !== "active") {
    return {
      ok: false,
      error:
        "Mark the template active first, then make it live in the client portal.",
    };
  }

  const { error } = await admin
    .from("consent_form_templates")
    .update({ is_live: nextIsLive })
    .eq("id", id)
    .eq("studio_id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "consent_template_live_failed",
        code: dbErrorCode(error),
        templateId: id,
        next_is_live: nextIsLive,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Couldn't update live state." };
  }

  revalidatePath("/settings/consent");
  return { ok: true };
}

const BOOKING_REQUIREMENTS = ["before_booking", "after_booking", "not_requested"] as const;

export async function setConsentTemplateBookingRequirementAction(
  formData: FormData,
): Promise<ConsentTemplateStatusResult> {
  const id = fdStr(formData, "id");
  const requirement = fdStr(formData, "booking_requirement");
  if (!id) return { ok: false, error: "Missing template id." };
  if (!(BOOKING_REQUIREMENTS as readonly string[]).includes(requirement)) {
    return { ok: false, error: "Choose when clients complete this form." };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active) {
    return { ok: false, error: "Only studio owners can manage consent forms." };
  }

  const admin = createAdminClient();
  const { data: updated, error } = await admin
    .from("consent_form_templates")
    .update({ booking_requirement: requirement })
    .eq("id", id)
    .eq("studio_id", studio.id)
    .select("id");
  if (error || (updated ?? []).length === 0) {
    if (error) {
      console.error(
        JSON.stringify({
          event: "consent_template_booking_requirement_failed",
          code: dbErrorCode(error),
          templateId: id,
          timestamp: new Date().toISOString(),
        }),
      );
    }
    return { ok: false, error: error ? "Couldn't update this form." : "Template not found." };
  }

  revalidatePath("/settings/consent");
  return { ok: true };
}
