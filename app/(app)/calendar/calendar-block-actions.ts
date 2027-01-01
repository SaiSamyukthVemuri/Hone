"use server";

import { timed } from "@/lib/observability/perf-timing";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { ALL_PRACTITIONERS_SCOPE_VALUE } from "@/lib/calendar/block-scope";
import { dbErrorCode } from "@/lib/logging/error-class";

const TIME_RE = /^\d{2}:\d{2}$/;
const REASON_MAX = 200;
const DEFAULT_CATEGORY = "other";

export type CalendarBlockResult =
  | { ok: true }
  | { ok: false; error: string };

export async function createCalendarTimedBlockAction(
  formData: FormData,
): Promise<CalendarBlockResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) {
    return {
      ok: false,
      error: "Inactive practitioners cannot block time.",
    };
  }

  const dateStr = (formData.get("date") ?? "").toString().trim();
  const startLocal = (formData.get("start_local") ?? "").toString().trim();
  const endLocal = (formData.get("end_local") ?? "").toString().trim();
  const reasonRaw = (formData.get("reason") ?? "").toString().trim();

  if (!dateStr || !startLocal || !endLocal) {
    return { ok: false, error: "Date and start / end times are required." };
  }
  if (!TIME_RE.test(startLocal) || !TIME_RE.test(endLocal)) {
    return { ok: false, error: "Times must be in HH:MM format." };
  }
  if (startLocal >= endLocal) {
    return { ok: false, error: "End time must be after start time." };
  }
  if (reasonRaw.length > REASON_MAX) {
    return {
      ok: false,
      error: `Reason must be ${REASON_MAX} characters or fewer.`,
    };
  }

  const startsAt = utcInstantFromLocal(
    dateStr,
    startLocal,
    studio.timezone,
  ).toISOString();
  const endsAt = utcInstantFromLocal(
    dateStr,
    endLocal,
    studio.timezone,
  ).toISOString();
  if (new Date(endsAt).getTime() <= Date.now()) {
    return { ok: false, error: "Blocked time must end in the future." };
  }

  let practitionerId: string | null = null;
  if (!studio.practitioner_capacity_enabled && practitioner.role !== "owner") {
    return {
      ok: false,
      error: "Only the studio owner can block time for the whole studio. Ask the owner to add this block.",
    };
  }
  if (studio.practitioner_capacity_enabled) {
    if (practitioner.role !== "owner") {
      practitionerId = practitioner.id;
    } else {
      const scopeRaw = (formData.get("block_scope") ?? "").toString().trim();
      if (!scopeRaw) {
        return { ok: false, error: "Choose who this block applies to." };
      }
      practitionerId = scopeRaw === ALL_PRACTITIONERS_SCOPE_VALUE ? null : scopeRaw;
    }
  }

  const supabase = await createClient();
  const row: Record<string, unknown> = {
    studio_id: studio.id,
    starts_at: startsAt,
    ends_at: endsAt,
    category: DEFAULT_CATEGORY,
    private_note: reasonRaw.length > 0 ? reasonRaw : null,
    created_by: practitioner.id,
  };
  if (practitionerId) row.practitioner_id = practitionerId;
  const { failureCode } = await timed("calendar.block-confirmation", async () => {
    const { error } = await supabase.from("studio_timed_blocks").insert(row);
    return { ok: error === null, failureCode: error ? dbErrorCode(error) : null };
  });
  if (failureCode) {
    if (failureCode === "23P01") {
      return {
        ok: false,
        error: "That time overlaps an existing block or appointment.",
      };
    }
    const scoped = scopedBlockErrorMessage(failureCode, practitioner.role === "owner", practitionerId !== null);
    if (scoped) return { ok: false, error: scoped };
    console.error(
      JSON.stringify({
        event: "calendar_timed_block_insert_failed",
        code: failureCode,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: classifiedBlockError(failureCode) };
  }

  revalidatePath("/calendar");
  revalidatePath("/settings/availability");
  return { ok: true };
}

function classifiedBlockError(code: string | undefined): string {
  switch (code) {
    case "42501":
      return "You do not have permission to add this block.";
    case "23503":
      return "That practitioner or studio is no longer available. Refresh the calendar and try again.";
    case "23514":
      return "That block is not allowed for this studio. Refresh the calendar and try again.";
    case "22007":
    case "22008":
    case "22P02":
    case "22001":
    case "23502":
      return "That block could not be saved. Check the date, times and reason, then try again.";
    case "55P03":
    case "57014":
    case "40001":
    case "40P01":
      return "The calendar is busy right now. Try again in a moment.";
    default:
      return "We could not add that block. Try again in a moment.";
  }
}

function scopedBlockErrorMessage(
  code: string | undefined,
  isOwner: boolean,
  scoped: boolean,
): string | null {
  if (!scoped) return null;
  switch (code) {
    case "42501":
      return isOwner
        ? "Per-practitioner scheduling is not enabled for this studio, so this block must apply to all practitioners."
        : "This block could not be saved for you only. Ask the studio owner to add it.";
    case "23514":
      return "That practitioner is no longer active. Choose an active practitioner, or make this block apply to all practitioners.";
    case "23503":
      return "That practitioner does not belong to this studio.";
    default:
      return null;
  }
}
