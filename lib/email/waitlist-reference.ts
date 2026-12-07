import { emailBookingReference } from "@/lib/email/booking-reference";
import type { WaitlistSubmission } from "@/lib/booking/new-client-waitlist";
import { hashFingerprint } from "@/lib/portal/tokens";

export function emailWaitlistReference(opaqueId: string): string {
  return emailBookingReference(`waitlist:${opaqueId}`);
}

export function waitlistJoinReference(entryId: string | null, submission: WaitlistSubmission): string | null {
  if (entryId) return emailWaitlistReference(`join:${entryId}`);
  const fingerprint = hashFingerprint(
    JSON.stringify(["waitlist-join", submission.name, submission.email, submission.phone]),
  );
  return fingerprint ? emailWaitlistReference(`join-sub:${fingerprint}`) : null;
}
