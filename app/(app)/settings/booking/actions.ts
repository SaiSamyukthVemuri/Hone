"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import {
  BookingSettingsError,
  bookingSettingsErrorUrl,
  parseBookingSettingsView,
  type BookingSettingsErrorCode,
} from "@/lib/booking/settings-error-codes";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { BUFFER_PRESET_MINUTES } from "@/lib/booking/buffer-presets";
import { PUBLIC_BOOKING_HORIZON_MONTHS_VALUES } from "@/lib/booking/horizon";
import { STUDIO_SLUG_RE, isReservedStudioSlug } from "@/lib/studios/reserved-identity";
import { parseStudioTimezone } from "@/lib/studios/studio-timezone";
import { BOOKING_INTAKE_POLICIES } from "@/lib/booking/card-slot-contract";

function trimmed(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value.trim() : "";
}

function nullable(value: FormDataEntryValue | null): string | null {
  const t = trimmed(value);
  return t.length === 0 ? null : t;
}

function parseInteger(
  value: FormDataEntryValue | null,
  fallback: number,
): number {
  const t = trimmed(value);
  if (!t) return fallback;
  const n = parseInt(t, 10);
  return Number.isFinite(n) ? n : fallback;
}

const BUFFER_PRESET_STRINGS = BUFFER_PRESET_MINUTES.map(String);
function parseBufferPreset(value: FormDataEntryValue | null): number {
  const raw = trimmed(value);
  if (!BUFFER_PRESET_STRINGS.includes(raw)) {
    throw new BookingSettingsError("buffer_invalid");
  }
  return Number(raw);
}

const HORIZON_MONTH_STRINGS = PUBLIC_BOOKING_HORIZON_MONTHS_VALUES.map(String);
function parsePublicBookingHorizonMonths(
  value: FormDataEntryValue | null,
): number {
  const raw = trimmed(value);
  if (!HORIZON_MONTH_STRINGS.includes(raw)) {
    throw new BookingSettingsError("horizon_invalid");
  }
  return Number(raw);
}

async function assertOwner(): Promise<{
  studioId: string;
  currentSlug: string | null;
  currentTimezone: string | null;
}> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    throw new BookingSettingsError("not_owner");
  }
  return {
    studioId: studio.id,
    currentSlug: typeof studio.slug === "string" ? studio.slug : null,
    currentTimezone: typeof studio.timezone === "string" ? studio.timezone : null,
  };
}

export async function updateStudioBookingPrefsAction(
  formData: FormData,
): Promise<void> {
  let failureCode: BookingSettingsErrorCode | null = null;
  const view = parseBookingSettingsView(formData.get("view"));

  try {
    const { studioId, currentSlug, currentTimezone } = await assertOwner();

    const update: Record<string, string | number | null> = {};
    if (formData.has("timezone")) {
      const tz = parseStudioTimezone(formData.get("timezone"), currentTimezone);
      if (!tz.ok) {
        throw new BookingSettingsError(tz.reason === "required" ? "timezone_required" : "timezone_invalid");
      }
      update.timezone = tz.value;
    }
    if (formData.has("default_appointment_duration_minutes")) {
      const defaultDuration = parseInteger(
        formData.get("default_appointment_duration_minutes"),
        60,
      );
      if (defaultDuration < 5 || defaultDuration > 480) {
        throw new BookingSettingsError("duration_invalid");
      }
      update.default_appointment_duration_minutes = defaultDuration;
    }
    if (formData.has("buffer_minutes")) {
      update.buffer_minutes = parseBufferPreset(formData.get("buffer_minutes"));
    }
    if (formData.has("public_booking_horizon_months")) {
      update.public_booking_horizon_months = parsePublicBookingHorizonMonths(
        formData.get("public_booking_horizon_months"),
      );
    }
    let slugRaw = currentSlug;
    if (formData.has("slug")) {
      slugRaw = trimmed(formData.get("slug")).toLowerCase();
      if (!STUDIO_SLUG_RE.test(slugRaw)) {
        throw new BookingSettingsError("slug_invalid");
      }
      if (slugRaw !== currentSlug && isReservedStudioSlug(slugRaw)) {
        throw new BookingSettingsError("slug_reserved");
      }
      update.slug = slugRaw;
    }
    if (formData.has("booking_card_policy")) {
      const policy = trimmed(formData.get("booking_card_policy"));
      if (policy !== "disabled" && policy !== "optional" && policy !== "required") {
        throw new BookingSettingsError("card_policy_unavailable");
      }
      if (policy !== "disabled") {
        const { isFirstVisitCardReady } = await import("@/lib/booking/first-visit-card");
        if (!(await isFirstVisitCardReady(studioId))) throw new BookingSettingsError("card_policy_unavailable");
      }
      update.booking_card_policy = policy;
    }
    if (formData.has("booking_intake_policy")) {
      const policy = trimmed(formData.get("booking_intake_policy"));
      if (!(BOOKING_INTAKE_POLICIES as readonly string[]).includes(policy)) {
        throw new BookingSettingsError("intake_policy_invalid");
      }
      update.booking_intake_policy = policy;
    }
    if (formData.has("address")) update.address = nullable(formData.get("address"));
    if (formData.has("booking_description")) {
      update.booking_description = nullable(formData.get("booking_description"));
    }
    if (Object.keys(update).length === 0) {
      throw new BookingSettingsError("save_failed");
    }

    const supabase = await createClient();
    const { error } = await supabase
      .from("studios")
      .update(update)
      .eq("id", studioId);
    if (error) {
      if (error.code === "23505") {
        throw new BookingSettingsError("slug_taken");
      }
      if (error.code === "23514" && error.message?.includes("studio_slug_reserved")) {
        throw new BookingSettingsError("slug_reserved");
      }
      if (error.code === "23P01") {
        throw new BookingSettingsError("timezone_conflict");
      }
      console.error(
        JSON.stringify({
          event: "booking_settings_update_failed",
          code: dbErrorCode(error),
          timestamp: new Date().toISOString(),
        }),
      );
      throw new BookingSettingsError("save_failed");
    }
    revalidatePath("/settings/booking", "layout");
    revalidatePath("/settings/availability");
    revalidatePath("/settings/studio", "layout");
    revalidatePath("/calendar");
    if (slugRaw) revalidatePath(`/book/${slugRaw}`);
  } catch (err) {
    failureCode = err instanceof BookingSettingsError ? err.code : "save_failed";
  }

  if (failureCode) redirect(bookingSettingsErrorUrl(failureCode, view));
  redirect(`/settings/booking${view ? `/${view}` : ""}?saved=1`);
}

export async function updateNewClientAdmissionModeAction(
  formData: FormData,
): Promise<void> {
  let failureCode: BookingSettingsErrorCode | null = null;
  try {
    const { studioId } = await assertOwner();
    const intent = trimmed(formData.get("new_client_admission_mode"));

    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "set_new_client_admission_mode",
      { p_studio_id: studioId, p_mode: intent },
    );
    if (error) {
      failureCode = "admission_save_failed";
    } else {
      const row = Array.isArray(data) ? data[0] : data;
      const outcome = (row as { outcome?: string } | null)?.outcome ?? "unknown";
      if (outcome === "not_authorized") {
        failureCode = "admission_not_owner";
      } else if (outcome === "invalid_mode") {
        failureCode = "admission_invalid_mode";
      } else if (outcome === "legacy_waitlist_cutover_required") {
        failureCode = "admission_cutover_required";
      } else if (outcome !== "ok") {
        failureCode = "admission_save_failed";
      }
    }
  } catch {
    failureCode = "admission_save_failed";
  }

  revalidatePath("/settings/booking", "layout");
  redirect(failureCode ? bookingSettingsErrorUrl(failureCode, "link") : "/settings/booking/link?saved=1");
}

export async function updatePublicPractitionerChoiceAction(formData: FormData): Promise<void> {
  let failureCode: BookingSettingsErrorCode | null = null;
  try {
    const { studioId } = await assertOwner();
    const enabled = formData.get("public_practitioner_choice_enabled") === "on";
    const supabase = await createClient();
    const { error } = await supabase
      .from("studios")
      .update({ public_practitioner_choice_enabled: enabled })
      .eq("id", studioId);
    if (error) {
      console.error(JSON.stringify({ event: "practitioner_choice_update_failed", code: dbErrorCode(error) }));
      failureCode = "practitioner_choice_save_failed";
    }
  } catch (err) {
    failureCode = err instanceof BookingSettingsError ? err.code : "practitioner_choice_save_failed";
  }
  revalidatePath("/settings/booking", "layout");
  redirect(failureCode ? bookingSettingsErrorUrl(failureCode, "link") : "/settings/booking/link?saved=1");
}
