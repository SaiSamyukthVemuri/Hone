"use server";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import {
  eraseAnswers,
  keepWithdrawal,
  linkFollowUpAppointment,
  markDeclineHandled,
} from "@/lib/waitlist/followups-owner";
import { noticeFor, type FollowUpNotice } from "@/lib/waitlist/follow-up-notice";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BACK = WAITLIST_PATH;

function field(formData: FormData, name: string): string | null {
  const v = formData.get(name);
  return typeof v === "string" && UUID.test(v) ? v : null;
}

async function ownerSession() {
  if (!waitlistDeclineAnswersEnabled()) return null;
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.user_id) return null;
  return { studioId: studio.id, actorUserId: practitioner.user_id };
}

function back(notice: FollowUpNotice): never {
  revalidatePath(BACK);
  redirect(`${BACK}?fu=${notice}#follow-up`);
}

export async function markHandledAction(formData: FormData): Promise<void> {
  const id = field(formData, "followupId");
  const s = await ownerSession();
  if (!id || !s) back("refused");
  back(noticeFor(await markDeclineHandled(s.studioId, s.actorUserId, id)));
}

export async function keepWithdrawalAction(formData: FormData): Promise<void> {
  const id = field(formData, "followupId");
  const s = await ownerSession();
  if (!id || !s) back("refused");
  back(noticeFor(await keepWithdrawal(s.studioId, s.actorUserId, id)));
}

export async function eraseAnswersAction(formData: FormData): Promise<void> {
  const id = field(formData, "followupId");
  const s = await ownerSession();
  if (!id || !s) back("refused");
  back(noticeFor(await eraseAnswers(s.studioId, s.actorUserId, id)));
}

export async function linkAppointmentAction(formData: FormData): Promise<void> {
  const id = field(formData, "followupId");
  const appointmentId = field(formData, "appointmentId");
  const s = await ownerSession();
  if (!id || !appointmentId || !s) back("refused");
  back(noticeFor(await linkFollowUpAppointment(s.studioId, s.actorUserId, id, appointmentId)));
}
