import "server-only";

import { isNewClientWaitlistEnabled } from "@/lib/booking/new-client-waitlist";

import type { Service } from "@/lib/types/database";
import { isConsultationService } from "@/lib/booking/consultation";

export const FREE_CONSULT_WAITLIST_ONLY_CODE =
  "free_consultation_waitlist_only" as const;

export type FreeConsultWaitlistOnlyCode =
  typeof FREE_CONSULT_WAITLIST_ONLY_CODE;

export const FREE_CONSULT_WAITLIST_ONLY_EYEBROW = "Reschedule consultation";

export const FREE_CONSULT_WAITLIST_ONLY_HEADLINE =
  "Free consultations can't be rescheduled";

export const FREE_CONSULT_WAITLIST_ONLY_BODY =
  "Your current consultation is still booked. If you need a different date, cancel this appointment first. After cancelling, you can join the waitlist for the next available consultation.";

export const FREE_CONSULT_WAITLIST_ONLY_ERROR =
  "Free consultations can't be rescheduled. Cancel this appointment if you need a different date, then join the waitlist for the next available consultation.";

export const FREE_CONSULT_WAITLIST_ONLY_CANCEL_HEADING = "Before you cancel";

export const FREE_CONSULT_WAITLIST_ONLY_CANCEL_WARNING =
  "This free consultation can't be rescheduled. If you cancel this appointment, you'll lose this time and will need to join the waitlist before booking another free consultation.";

export type FreeConsultPolicyService = Pick<
  Service,
  "modality" | "name" | "price_cents"
>;

export function isFreeConsultWaitlistOnlyReschedule(input: {
  studioSlug: string | null | undefined;
  service: FreeConsultPolicyService | null | undefined;
}): boolean {
  const { studioSlug, service } = input;
  if (!isNewClientWaitlistEnabled(studioSlug)) return false;
  if (!service) return false;
  if (!isConsultationService(service)) return false;
  return service.price_cents === 0;
}
