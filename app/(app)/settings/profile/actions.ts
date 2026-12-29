"use server";

import { SUBMISSION_REQUIRED } from "@/lib/actions/submission";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { isPractitionerColor } from "@/lib/practitioner-colors";
import {
  generateCalendarFeedToken,
  hashCalendarFeedToken,
} from "@/lib/calendar-feed/token";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { userFacingDbFailure } from "@/lib/logging/user-facing-db-failure";

export async function updateOwnProfileAction(formData: FormData): Promise<ActionResult> {
  const { studio } = await getCurrentPractitionerWithStudio();
  const rawName = formData.get("display_name");
  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    return actionFailed("Enter your name, then save again.");
  }
  const displayName = rawName.trim();

  const supabase = await createClient();
  const { data: updatedId, error } = await supabase.rpc(
    "update_own_practitioner_profile",
    { p_studio_id: studio.id, p_display_name: displayName, p_color: null },
  );
  if (error) {
    return actionFailed(userFacingDbFailure("save your name", error, "update_own_profile_name_failed"));
  }
  if (!updatedId) {
    return actionFailed("Your account is no longer active in this studio, so the change was not saved. Ask the studio owner.");
  }

  revalidatePath("/settings/profile");
  revalidatePath("/settings/studio", "layout");
  revalidatePath("/settings/team");
  revalidatePath("/dashboard");
  return ACTION_OK;
}

export async function updatePractitionerColorAction(
  formData: FormData,
): Promise<ActionResult> {
  const { studio } = await getCurrentPractitionerWithStudio();
  const token = formData.get("color");
  if (!isPractitionerColor(token)) {
    return actionFailed("Pick one of the colors shown.");
  }

  const supabase = await createClient();
  const { data: updatedId, error } = await supabase.rpc(
    "update_own_practitioner_profile",
    { p_studio_id: studio.id, p_display_name: null, p_color: token },
  );
  if (error) {
    return actionFailed(userFacingDbFailure("save your color", error, "update_own_profile_color_failed"));
  }
  if (!updatedId) {
    return actionFailed("Your account is no longer active in this studio, so the change was not saved. Ask the studio owner.");
  }

  revalidatePath("/settings/profile");
  revalidatePath("/calendar");
  return ACTION_OK;
}

export type CalendarFeedResult =
  | { ok: true; token: string }
  | { ok: false; error: string };

export async function rotateCalendarFeedTokenAction(requestId?: string): Promise<CalendarFeedResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot manage feeds." };
  }
  if (typeof requestId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) return SUBMISSION_REQUIRED;
  const supabase = await createClient();
  const token = generateCalendarFeedToken();
  const tokenHash = hashCalendarFeedToken(token);
  const { data: rotatedId, error } = await supabase.rpc(
    "rotate_own_calendar_feed_token_once",
    { p_studio_id: studio.id, p_token_hash: tokenHash, p_request_id: requestId },
  );
  if (error || !rotatedId) {
    return {
      ok: false,
      error: "This request may have already changed your calendar link. If you did not receive it, generate a new one.",
    };
  }
  revalidatePath("/settings/profile");
  return { ok: true, token };
}

export async function clearCalendarFeedTokenAction(): Promise<CalendarFeedResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return { ok: false, error: "Inactive practitioners cannot manage feeds." };
  }
  const supabase = await createClient();
  const { data: clearedId, error } = await supabase.rpc(
    "set_own_calendar_feed_token_hash",
    { p_studio_id: studio.id, p_token_hash: null },
  );
  if (error || !clearedId) {
    return {
      ok: false,
      error: "Could not disable the calendar feed. Try again.",
    };
  }
  revalidatePath("/settings/profile");
  return { ok: true, token: "" };
}
