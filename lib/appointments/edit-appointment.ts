import { appointmentStartFromLocal, type LocalTimeProblem } from "@/lib/booking/local-time-policy";
import { localDateString, localTimeString, resolveLocalTime, type TimeFormat } from "@/lib/booking/tz";

export type EditField = "time" | "duration" | "service" | "practitioner" | "notes";

export type EditableAppointment = {
  startsAt: string;
  durationMinutes: number;
  serviceId: string | null;
  practitionerId: string | null;
  notes: string | null;
};

export const EDIT_DURATION_MIN = 15;
export const EDIT_DURATION_MAX = 360;
export const EDIT_DURATION_STEP = 15;
export const EDIT_NOTES_MAX = 2000;

export function normalizeEditNotes(notes: string | null | undefined): string | null {
  const t = (notes ?? "").trim();
  return t === "" ? null : t;
}

export function editChanges(current: EditableAppointment, next: EditableAppointment): EditField[] {
  const out: EditField[] = [];
  if (new Date(current.startsAt).getTime() !== new Date(next.startsAt).getTime()) out.push("time");
  if (current.durationMinutes !== next.durationMinutes) out.push("duration");
  if ((current.serviceId ?? null) !== (next.serviceId ?? null)) out.push("service");
  if ((current.practitionerId ?? null) !== (next.practitionerId ?? null)) out.push("practitioner");
  if (normalizeEditNotes(current.notes) !== normalizeEditNotes(next.notes)) out.push("notes");
  return out;
}

// Constraint: an unchanged wall-clock time keeps its stored instant, since the repeated DST hour has two.
export function editStart(p: {
  originalStartsAt: string;
  localDate: string;
  localTime: string;
  timezone: string;
  timeFormat: TimeFormat;
  occurrence?: string | null;
}): { ok: true; instant: Date } | LocalTimeProblem | null {
  const original = new Date(p.originalStartsAt);
  if (!p.occurrence && localDateString(original, p.timezone) === p.localDate && localTimeString(original, p.timezone) === p.localTime) {
    return { ok: true, instant: original };
  }
  return appointmentStartFromLocal(p.localDate, p.localTime, p.timezone, p.timeFormat, p.occurrence);
}

export function repeatedHourOccurrence(instant: Date, timezone: string): "first" | "second" | null {
  const r = resolveLocalTime(localDateString(instant, timezone), localTimeString(instant, timezone), timezone);
  if (r.kind !== "ambiguous") return null;
  return r.earlier.getTime() === instant.getTime() ? "first" : "second";
}

export function editServiceReady(p: {
  originalServiceId: string | null;
  serviceId: string;
  originalDuration: number;
  duration: number;
}): boolean {
  if (p.serviceId) return true;
  return p.originalServiceId === null && p.duration === p.originalDuration;
}

export function editPractitionerReady(p: {
  originalPractitionerId: string | null;
  practitionerId: string;
  practitionerRequired: boolean;
}): boolean {
  if (p.practitionerId) return true;
  return p.originalPractitionerId === null && !p.practitionerRequired;
}

export function editDurationOptions(p: { current: number; serviceDefault: number | null; canOverride: boolean }): number[] {
  const set = new Set<number>([p.current]);
  if (p.serviceDefault != null) set.add(p.serviceDefault);
  if (p.canOverride) {
    for (let m = EDIT_DURATION_MIN; m <= EDIT_DURATION_MAX; m += EDIT_DURATION_STEP) set.add(m);
  }
  return Array.from(set).sort((a, b) => a - b);
}

export type EditNoticeKind = "moved" | "reassigned" | "moved_and_reassigned" | "updated";

export function editNotificationPlan(
  changed: readonly EditField[],
  noticeEnabled: boolean,
): { kind: EditNoticeKind | null; otherChanges: boolean } {
  const time = changed.includes("time");
  const who = changed.includes("practitioner");
  const shape = changed.includes("duration") || changed.includes("service");
  if (shape && noticeEnabled) return { kind: "updated", otherChanges: false };
  if (time || who) {
    return { kind: time && who ? "moved_and_reassigned" : time ? "moved" : "reassigned", otherChanges: shape };
  }
  return { kind: null, otherChanges: false };
}

export function editSameDayCheckNeeded(previousStartsAt: string, nextStartsAt: string, timezone: string): boolean {
  return localDateString(new Date(previousStartsAt), timezone) !== localDateString(new Date(nextStartsAt), timezone);
}

export type EditRefusalCode =
  | "stale"
  | "unconfirmed"
  | "conflict"
  | "outside_availability"
  | "buffer_gap"
  | "not_offered"
  | "protected"
  | "no_change"
  | "not_authorized"
  | "invalid";

const PROTECTED: Record<string, string> = {
  linked_session: "This visit has been charted, so its service and length can't change. You can still change the time or notes.",
  payment_state: "This visit has a payment or bill, so its service and length can't change. You can still change the time or notes.",
  settled: "This visit has been settled, so its service and length can't change. You can still change the time or notes.",
  manual_fee: "This visit has a cancellation or no-show fee, so its service and length can't change. You can still change the time or notes.",
  postcare_sent: "Aftercare was sent for this visit, so its service and length can't change.",
  postcare_in_flight: "Aftercare is being sent for this visit, so its service and length can't change right now.",
  rescheduled: "This appointment was rescheduled to a new booking, so it can't be edited.",
};

export const EDIT_UNCONFIRMED = {
  code: "unconfirmed",
  error: "We couldn't confirm that these changes were saved. Load the latest details to check, then try again if they are missing.",
} as const;

export function editRefusal(result: string): { code: EditRefusalCode; error: string } {
  if (result.startsWith("protected_")) {
    const why = PROTECTED[result.slice("protected_".length)];
    return { code: "protected", error: why ?? "This visit can't have its service or length changed." };
  }
  switch (result) {
    case "stale_appointment":
      return { code: "stale", error: "This appointment has changed since this form was opened. Load the latest details and try again." };
    case "buffer_gap":
      return { code: "buffer_gap", error: "This change leaves less than the studio's usual gap before or after another appointment." };
    case "not_offered":
      return { code: "not_offered", error: "That start time isn't one of the open times for this length. Choose an open time." };
    case "buffer_conflict":
      return { code: "conflict", error: "This change leaves less than the studio's usual gap before or after another appointment. Choose another start time or a shorter length." };
    case "conflict":
      return { code: "conflict", error: "This change overlaps another appointment or blocked time. Choose another start time or a shorter length." };
    case "outside_availability":
      return { code: "outside_availability", error: "This change runs outside the practitioner's working hours." };
    case "studio_blocked":
      return { code: "conflict", error: "The studio is closed on that day. Choose another date." };
    case "studio_closed":
      return { code: "outside_availability", error: "The studio isn't open on that day." };
    case "studio_outside_hours":
      return { code: "outside_availability", error: "This change runs outside the studio's opening hours." };
    case "practitioner_off_day":
      return { code: "outside_availability", error: "The practitioner isn't working on that day." };
    case "practitioner_closed":
      return { code: "conflict", error: "The practitioner isn't working on that day. Choose another date." };
    case "no_change":
      return { code: "no_change", error: "Nothing has changed yet." };
    case "not_authorized":
      return { code: "not_authorized", error: "You can't make this change. Ask the studio owner." };
    case "appointment_not_found":
      return { code: "invalid", error: "This appointment could not be found." };
    case "appointment_not_editable":
      return { code: "invalid", error: "This appointment has started, finished or been cancelled, so it can no longer be edited." };
    case "invalid_time":
      return { code: "invalid", error: "Choose a start time in the future." };
    case "invalid_service":
      return { code: "invalid", error: "Choose an active service." };
    case "invalid_duration":
      return { code: "invalid", error: "Choose a length between 15 minutes and 6 hours, in steps of 15 minutes." };
    case "invalid_practitioner":
      return { code: "invalid", error: "That practitioner isn't active in this studio." };
    case "not_eligible":
      return { code: "invalid", error: "That practitioner isn't set up for this service." };
    case "booking_paused":
      return { code: "invalid", error: "Changes are paused for this studio right now." };
    case "notes_too_long":
      return { code: "invalid", error: `Notes can be up to ${EDIT_NOTES_MAX} characters.` };
    default:
      return { code: "invalid", error: "We couldn't save these changes. Please try again." };
  }
}
