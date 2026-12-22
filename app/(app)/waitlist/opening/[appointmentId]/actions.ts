"use server";

import { revalidatePath } from "next/cache";

import { inviteToBookAction } from "@/app/(app)/settings/waitlist/invite-actions";
import type { InviteOutcomeResult } from "@/components/waitlist/invite-outcome-boundary";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { inviteSubmissionFromFormData } from "@/lib/waitlist/b4-invitation-draft";
import { readConsultationStarts, readFreedTime } from "@/lib/waitlist/cancellation-opening-read";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";

export async function inviteForOpeningAction(appointmentId: string, formData: FormData): Promise<InviteOutcomeResult> {
  const viewer = await getCurrentPractitionerWithStudio();
  if (viewer.practitioner.role !== "owner") return { outcome: { state: "refused", code: "not_owner" } };

  const parsed = inviteSubmissionFromFormData(formData);
  const serviceId = parsed.ok ? parsed.submission.serviceId : null;
  if (typeof serviceId !== "string" || serviceId.trim() === "") return { outcome: null, reason: "malformed_submission" };

  const freed = await readFreedTime(await createClient(), viewer, String(appointmentId), new Date());
  if (freed.kind === "unavailable") return { outcome: { state: "refused", code: "estimate_unreadable" } };
  if (freed.kind === "none") return { outcome: null, reason: "opening_taken" };
  const starts = await readConsultationStarts(viewer.studio, freed.freed, serviceId);
  if (!starts.ok) return { outcome: { state: "refused", code: "estimate_unreadable" } };
  if (starts.starts.length === 0) return { outcome: null, reason: "opening_taken" };

  const result = await inviteToBookAction(formData);
  if (result.outcome?.state === "committed") revalidatePath(`${WAITLIST_PATH}/opening/${freed.freed.appointmentId}`);
  return result;
}
