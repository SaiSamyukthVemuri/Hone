"use server";

import { noShowEmailFlagOn } from "@/lib/email/no-show-email-flag";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import type { BirthdayReminderColor } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";
import { parseClientSelfServiceForm } from "@/lib/booking/client-self-service-form";
import { RESERVED_STUDIO_NAME_MESSAGE, isReservedStudioName } from "@/lib/studios/reserved-identity";
import { fallbacksClearedBy } from "@/lib/messages/channel-mode";

function nullableString(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

const BIRTHDAY_COLOR_VALUES: ReadonlyArray<BirthdayReminderColor> = [
  "purple",
  "orange",
  "blue",
  "green",
  "neutral",
];
function parseBirthdayColor(
  value: FormDataEntryValue | null,
): BirthdayReminderColor | null {
  const t = typeof value === "string" ? value.trim() : "";
  return (BIRTHDAY_COLOR_VALUES as ReadonlyArray<string>).includes(t)
    ? (t as BirthdayReminderColor)
    : null;
}

export async function updateStudioAction(formData: FormData): Promise<ActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return actionFailed("Only the studio owner can change studio settings.");
  }
  const renderedStudioId = formData.get("rendered_studio_id");
  if (typeof renderedStudioId === "string" && renderedStudioId !== studio.id) {
    return actionFailed("This page was opened for a different studio. Reload it, then save again.");
  }

  const name = nullableString(formData.get("name"));
  if (!name) {
    return actionFailed("Enter a studio name, then save again.");
  }
  if (name !== studio.name && isReservedStudioName(name)) {
    return actionFailed(RESERVED_STUDIO_NAME_MESSAGE);
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({
      name,
      legal_entity_name: nullableString(formData.get("legal_entity_name")),
    })
    .eq("id", studio.id);

  if (error) {
    if (error.code === "23514" && error.message?.includes("studio_name_reserved")) {
      return actionFailed(RESERVED_STUDIO_NAME_MESSAGE);
    }
    return actionFailed(userFacingDbFailure("save the studio details", error, "update_studio_failed"));
  }

  revalidatePath("/dashboard");
  revalidatePath("/settings/studio", "layout");
  revalidatePath("/settings/team");
  return ACTION_OK;
}

export type StudioDisplayPreferencesResult =
  | { ok: true }
  | { ok: false; error: string };

export async function updateStudioDisplayPreferencesAction(
  formData: FormData,
): Promise<StudioDisplayPreferencesResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return { ok: false, error: "Only studio owners can change studio display preferences." };
  }

  const color = parseBirthdayColor(formData.get("birthday_reminder_color"));
  const rawTimeFormat = formData.get("time_format");
  if (!color || (rawTimeFormat !== "12h" && rawTimeFormat !== "24h")) {
    return { ok: false, error: "Choose a valid birthday colour and time format." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({ birthday_reminder_color: color, time_format_preference: rawTimeFormat })
    .eq("id", studio.id);
  if (error) {
    return { ok: false, error: userFacingDbFailure("save the display preferences", error, "update_studio_display_prefs_failed") };
  }

  revalidatePath("/dashboard");
  revalidatePath("/calendar");
  revalidatePath("/settings/calendar", "layout");
  revalidatePath("/settings/studio", "layout");
  return { ok: true };
}

export type EmailSettingsResult = { ok: true } | { ok: false; error: string };

function readBool(formData: FormData, key: string): boolean {
  return formData.get(key) === "true";
}

export async function setStudioEmailSettingsAction(
  formData: FormData,
): Promise<EmailSettingsResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return {
      ok: false,
      error: "Only studio owners can change email settings.",
    };
  }

  const next = {
      send_confirmation_emails: readBool(formData, "send_confirmation_emails"),
      notify_practitioner_on_new_booking: readBool(
        formData,
        "notify_practitioner_on_new_booking",
      ),
      send_24h_reminders: readBool(formData, "send_24h_reminders"),
      send_2h_reminders: readBool(formData, "send_2h_reminders"),
      send_intake_reminders: readBool(formData, "send_intake_reminders"),
      auto_mark_no_shows: false,
      send_no_show_followup: noShowEmailFlagOn() && readBool(formData, "send_no_show_followup"),
      show_treatment_time_to_clients: readBool(
        formData,
        "show_treatment_time_to_clients",
      ),
  };
  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({ ...next, ...fallbacksClearedBy(next) })
    .eq("id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "studio_email_settings_update_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  revalidatePath("/settings/studio", "layout");
  return { ok: true };
}

export async function setClientSelfServiceAction(
  formData: FormData,
): Promise<EmailSettingsResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return {
      ok: false,
      error: "Only studio owners can change client self-service settings.",
    };
  }
  const parsed = parseClientSelfServiceForm(formData);
  if (!parsed) {
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({
      client_cancellation_enabled: parsed.cancellation,
      client_reschedule_enabled: parsed.reschedule,
    })
    .eq("id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "studio_client_self_service_update_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  revalidatePath("/settings/studio", "layout");
  return { ok: true };
}

export async function setStudioManagedAppointmentsAction(formData: FormData): Promise<EmailSettingsResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: "Only studio owners can change appointment management." };
  const raw = formData.get("studio_managed_appointments");
  if (raw !== "true" && raw !== "false") return { ok: false, error: "Could not save settings. Please try again." };
  if (typeof (studio as { studio_managed_appointments?: unknown }).studio_managed_appointments !== "boolean") {
    return { ok: false, error: "Studio-managed appointments is not available yet. Your settings have not changed." };
  }
  const db = await createClient();
  const { data, error } = await db.rpc("set_studio_managed_appointments", { p_studio_id: studio.id, p_enabled: raw === "true" });
  if (error || data !== (raw === "true")) return { ok: false, error: "Could not confirm appointment management. Reload this page to check the current setting before trying again." };
  revalidatePath("/settings/studio", "layout");
  return { ok: true };
}

const POSTCARE_REVIEW_URL_RE = /^https?:\/\/[^\s]+$/;

export async function updateStudioPostcareAction(
  formData: FormData,
): Promise<ActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return actionFailed("Only the studio owner can change postcare settings.");
  }

  const aftercare = nullableString(formData.get("postcare_aftercare_text"));
  const warnings = nullableString(
    formData.get("postcare_warning_signs_text"),
  );
  const products = nullableString(
    formData.get("postcare_product_recommendations_text"),
  );
  const reviewUrl = nullableString(formData.get("postcare_review_url"));
  if (reviewUrl && !POSTCARE_REVIEW_URL_RE.test(reviewUrl)) {
    return actionFailed("The review link must be a full web address starting with https://. Fix it, or clear the field.");
  }
  const reviewPromptText = nullableString(
    formData.get("postcare_review_prompt_text"),
  );
  const contactEmail = nullableString(formData.get("postcare_contact_email"));
  if (contactEmail) {
    const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail);
    if (!looksLikeEmail) {
      return actionFailed("Enter a valid contact email address such as name@example.com, or clear the field.");
    }
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({
      postcare_aftercare_text: aftercare,
      postcare_warning_signs_text: warnings,
      postcare_product_recommendations_text: products,
      postcare_review_url: reviewUrl,
      postcare_review_prompt_text: reviewPromptText,
      postcare_contact_email: contactEmail,
    })
    .eq("id", studio.id);
  if (error) {
    return actionFailed(userFacingDbFailure("save the postcare settings", error, "update_studio_postcare_failed"));
  }

  const deliveryMode =
    formData.get("postcare_delivery_mode") === "auto_on_complete"
      ? "auto_on_complete"
      : "manual";
  const { error: modeError } = await supabase
    .from("studios")
    .update({ postcare_delivery_mode: deliveryMode })
    .eq("id", studio.id);
  if (
    modeError &&
    !/postcare_delivery_mode/i.test(modeError.message) &&
    modeError.code !== "PGRST204" &&
    modeError.code !== "42703"
  ) {
    return actionFailed(userFacingDbFailure("save the postcare delivery mode", modeError, "update_studio_postcare_mode_failed"));
  }

  revalidatePath("/settings/studio", "layout");
  revalidatePath("/settings/forms", "layout");
  return ACTION_OK;
}

export async function updateStudioPolicyAction(
  formData: FormData,
): Promise<ActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return actionFailed("Only the studio owner can change studio policies.");
  }

  const cancellation = nullableString(
    formData.get("cancellation_policy_text"),
  );
  const noShow = nullableString(formData.get("no_show_policy_text"));

  const supabase = await createClient();

  const { data: current, error: readErr } = await supabase
    .from("studios")
    .select("cancellation_policy_text, no_show_policy_text, policy_version, policy_updated_at")
    .eq("id", studio.id)
    .maybeSingle();
  if (readErr || !current) {
    return actionFailed(userFacingDbFailure("load the current policies", readErr ?? { code: "not_found" }, "update_studio_policy_read_failed"));
  }

  const changed =
    (current.cancellation_policy_text ?? null) !== (cancellation ?? null) ||
    (current.no_show_policy_text ?? null) !== (noShow ?? null);

  const nowIso = new Date().toISOString();
  const updates: Record<string, string | null> = {
    cancellation_policy_text: cancellation,
    no_show_policy_text: noShow,
  };
  if (changed) {
    updates.policy_version = nowIso;
    updates.policy_updated_at = nowIso;
  }

  const { error } = await supabase
    .from("studios")
    .update(updates)
    .eq("id", studio.id);
  if (error) {
    return actionFailed(userFacingDbFailure("save the policies", error, "update_studio_policy_failed"));
  }

  revalidatePath("/settings/forms", "layout");
  revalidatePath("/settings/payments", "layout");
  return ACTION_OK;
}
