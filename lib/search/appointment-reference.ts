import { emailBookingReference } from "@/lib/email/booking-reference";

const REFERENCE_SHAPE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

export function normalizeAppointmentReference(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/^(?:ref(?:erence)?\b[\s:.#-]*|#)/i, "")
    .trim()
    .toUpperCase();
  return REFERENCE_SHAPE.test(cleaned) ? cleaned : null;
}

export function appointmentIdsForReference(reference: string, ids: ReadonlyArray<string>): string[] {
  return ids.filter((id) => emailBookingReference(id) === reference);
}

export const REFERENCE_SCAN_PAGE = 1000;
export const REFERENCE_SCAN_CAP = 20000;
