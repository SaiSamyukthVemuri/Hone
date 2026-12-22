"use server";

import { revalidatePath } from "next/cache";

import { addDays, todayInTz } from "@/lib/booking/tz";
import { dismissToken, followUpKey, isFollowUpStamp, isLaterChoice, LATER_DAYS, laterToken } from "@/lib/retention/follow-up-model";
import { FOLLOW_UP_PATH } from "@/lib/retention/follow-up-page";
import { isAppointmentUuid } from "@/lib/sessions/session-start-refusal";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { dismissAttentionAction, restoreAttentionAction, type AttentionActionResult } from "../attention-actions";

const INVALID: AttentionActionResult = { ok: false, code: "invalid_item" };

function settled(result: AttentionActionResult): AttentionActionResult {
  if (result.ok) revalidatePath(FOLLOW_UP_PATH);
  return result;
}

export async function dismissFollowUpAction(clientId: unknown, stamp: unknown): Promise<AttentionActionResult> {
  const { practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, code: "refused" };
  if (typeof clientId !== "string" || !isAppointmentUuid(clientId) || !isFollowUpStamp(stamp)) return INVALID;
  return settled(await dismissAttentionAction(followUpKey(clientId), dismissToken(stamp)));
}

export async function deferFollowUpAction(clientId: unknown, stamp: unknown, choice: unknown): Promise<AttentionActionResult> {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, code: "refused" };
  if (typeof clientId !== "string" || !isAppointmentUuid(clientId) || !isFollowUpStamp(stamp) || !isLaterChoice(choice)) return INVALID;
  const until = addDays(todayInTz(studio.timezone), LATER_DAYS[choice]);
  return settled(await dismissAttentionAction(followUpKey(clientId), laterToken(until, stamp)));
}

export async function restoreFollowUpAction(clientId: unknown): Promise<AttentionActionResult> {
  const { practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, code: "refused" };
  if (typeof clientId !== "string" || !isAppointmentUuid(clientId)) return INVALID;
  return settled(await restoreAttentionAction(followUpKey(clientId)));
}
