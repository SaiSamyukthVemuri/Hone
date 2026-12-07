"use server";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { revalidatePath } from "next/cache";
import { clearLifecycleNotice } from "@/lib/waitlist/lifecycle-notice-cookie";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  getNewClientAdmissionMode,
  invitedBookingRefusalKind,
} from "@/lib/booking/new-client-admission";
import {
  inviteSubmissionFromFormData,
  WINDOW_DAYS_MAX,
  WINDOW_DAYS_MIN,
  type InviteSubmission,
} from "@/lib/waitlist/b4-invitation-draft";
import {
  admissionCommandAdapter,
  validateInviteInput,
} from "@/lib/waitlist/invite-to-book-adapter";
import { estimateWindowCapacityAction } from "./window-capacity-actions";
import type { InvitationOutcome, InviteToBookInput } from "@/lib/waitlist/invite-to-book-contract";

export type InviteActionResult =
  | { outcome: InvitationOutcome }
  | { outcome: null; reason: "malformed_submission" | "admission_closed" | "admission_unreadable" };

function isChosenServiceId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function rejectSubmission(s: InviteSubmission): "malformed_submission" | null {
  if (!s.entryId || typeof s.entryId !== "string") return "malformed_submission";
  if (!isChosenServiceId(s.serviceId)) return "malformed_submission";
  if (s.windowDays === null) return "malformed_submission";
  if (
    !Number.isInteger(s.windowDays) ||
    s.windowDays < WINDOW_DAYS_MIN ||
    s.windowDays > WINDOW_DAYS_MAX
  ) {
    return "malformed_submission";
  }
  if (s.allowedWeekdays !== null) {
    if (s.allowedWeekdays.length === 0) return "malformed_submission";
    if (s.allowedWeekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      return "malformed_submission";
    }
  }
  return null;
}

export async function inviteToBookAction(formData: FormData): Promise<InviteActionResult> {
  await clearLifecycleNotice();
  const parsed = inviteSubmissionFromFormData(formData);
  if (!parsed.ok) return { outcome: null, reason: "malformed_submission" };

  const s = parsed.submission;
  if (rejectSubmission(s)) {
    return { outcome: null, reason: "malformed_submission" };
  }

  const { serviceId, windowDays } = s;
  if (!isChosenServiceId(serviceId) || typeof windowDays !== "number") {
    return { outcome: null, reason: "malformed_submission" };
  }

  const input: InviteToBookInput = {
    entryId: s.entryId,
    scope: { serviceId, windowDays, allowedWeekdays: s.allowedWeekdays },
  };
  if (validateInviteInput(input)) {
    return { outcome: null, reason: "malformed_submission" };
  }

  let isOwner = false;
  try {
    const { studio, practitioner } = await getCurrentPractitionerWithStudio();
    isOwner = practitioner.role === "owner";
    const admission = await getNewClientAdmissionMode(studio);
    const refusal = await invitedBookingRefusalKind(admission);
    if (refusal) {
      return { outcome: null, reason: refusal === "closed" ? "admission_closed" : "admission_unreadable" };
    }
  } catch {
    return { outcome: null, reason: "admission_unreadable" };
  }

  if (isOwner) {
    const estimate = await estimateWindowCapacityAction({
      serviceId,
      windowDays,
      allowedWeekdays: s.allowedWeekdays === null ? null : [...s.allowedWeekdays],
    });
    if (!estimate.ok) return { outcome: { state: "refused", code: "estimate_unreadable" } };
    if (estimate.open <= 0) {
      if (s.beyondEstimate !== true) return { outcome: { state: "refused", code: "needs_estimate_confirmation" } };
      input.beyondEstimate = true;
    }
  }
  const outcome = await admissionCommandAdapter.inviteToBook(input);

  if (outcome.state === "committed") revalidatePath(WAITLIST_PATH);
  return { outcome };
}

export async function inviteToBookFormAction(formData: FormData): Promise<void> {
  await inviteToBookAction(formData);
}
