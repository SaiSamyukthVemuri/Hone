import {
  BILLING_LOCK_OWNER_CANCELED_MESSAGE,
  BILLING_LOCK_OWNER_MESSAGE,
  BILLING_LOCK_STAFF_MESSAGE,
  FREE_TIME_LOCK_OWNER_MESSAGE,
} from "@/lib/subscriptions/lock-message";
export const SESSION_START_REFUSALS = [
  "assigned_elsewhere",
  "other_client",
  "appointment_missing",
  "check_failed",
  "billing_paused",
] as const;

export type SessionStartRefusal = (typeof SESSION_START_REFUSALS)[number];

export function parseSessionStartRefusal(value: unknown): SessionStartRefusal | null {
  return typeof value === "string" &&
    (SESSION_START_REFUSALS as readonly string[]).includes(value)
    ? (value as SessionStartRefusal)
    : null;
}

export type BillingPauseOwnerReason = "unpaid" | "canceled" | "free_access_ended";

const OWNER_PAUSE_MESSAGE: Record<BillingPauseOwnerReason, string> = {
  unpaid: BILLING_LOCK_OWNER_MESSAGE,
  canceled: BILLING_LOCK_OWNER_CANCELED_MESSAGE,
  free_access_ended: FREE_TIME_LOCK_OWNER_MESSAGE,
};

export const ASSIGNED_ELSEWHERE_RAISED = "Appointment is assigned to a different practitioner.";

export function sessionStartRefusalCopy(
  code: SessionStartRefusal,
  assignedName: string | null,
  opts: { assigneeInactive?: boolean; billingOwnerReason?: BillingPauseOwnerReason | null } = {},
): { title: string; body: string } {
  switch (code) {
    case "assigned_elsewhere": {
      const who = assignedName?.trim() ? assignedName.trim() : "another practitioner";
      if (opts.assigneeInactive) {
        return {
          title: `This appointment is booked with ${who}, who no longer has access`,
          body:
            `${who} can no longer start this chart, and the booking cannot be linked to another ` +
            "practitioner's chart. You can start a session for this client without linking this appointment.",
        };
      }
      return {
        title: `This appointment is booked with ${who}`,
        body:
          `Only ${who} can start the chart for this appointment, so the treatment record stays with ` +
          `the person who performs it. Ask ${who} to open it and start the chart.`,
      };
    }
    case "other_client":
      return {
        title: "This appointment is for a different client",
        body: "Open the appointment from that client's record to start its chart.",
      };
    case "check_failed":
      return {
        title: "This appointment could not be checked just now",
        body: "Reload the page to try again. Nothing has been started or changed.",
      };
    case "billing_paused":
      return {
        title: "New chart entries are paused",
        body:
          (opts.billingOwnerReason ? OWNER_PAUSE_MESSAGE[opts.billingOwnerReason] : BILLING_LOCK_STAFF_MESSAGE) +
          " Existing records stay open to view.",
      };
    case "appointment_missing":
      return {
        title: "That appointment could not be found",
        body: "It may have been cancelled or removed. Start a session without an appointment, or open the calendar.",
      };
  }
}

const APPOINTMENT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAppointmentUuid(value: unknown): value is string {
  return typeof value === "string" && APPOINTMENT_UUID_RE.test(value);
}

export function appointmentPath(appointmentId: unknown): string {
  return isAppointmentUuid(appointmentId) ? `/calendar/${encodeURIComponent(appointmentId)}` : "/calendar";
}

export function sessionStartRefusalHref(
  clientId: string,
  appointmentId: string,
  code: SessionStartRefusal,
): string {
  const q = new URLSearchParams({ appointment_id: isAppointmentUuid(appointmentId) ? appointmentId : "invalid", refused: code });
  return `/clients/${encodeURIComponent(clientId)}/sessions/new?${q.toString()}`;
}

export function sessionStartBillingPausedHref(clientId: string, appointmentId: string | null): string {
  const q = new URLSearchParams({ ...(isAppointmentUuid(appointmentId) ? { appointment_id: appointmentId } : {}), refused: "billing_paused" });
  return `/clients/${encodeURIComponent(clientId)}/sessions/new?${q.toString()}`;
}

type AssigneeEmbed = { display_name?: string | null; active?: boolean | null };

export type StartAppointmentLookup = {
  studio_id: string;
  client_id: string;
  practitioner_id: string | null;
  practitioner?: AssigneeEmbed | AssigneeEmbed[] | null;
};

export function classifyAppointmentForStart(
  appt: StartAppointmentLookup | null,
  ctx: { studioId: string; clientId: string; practitionerId: string },
): { refusal: SessionStartRefusal | null; assignedName: string | null; assigneeInactive: boolean } {
  if (!appt || appt.studio_id !== ctx.studioId) return { refusal: "appointment_missing", assignedName: null, assigneeInactive: false };
  if (appt.client_id !== ctx.clientId) return { refusal: "other_client", assignedName: null, assigneeInactive: false };
  if (appt.practitioner_id && appt.practitioner_id !== ctx.practitionerId) {
    const joined = appt.practitioner;
    const assignee = Array.isArray(joined) ? joined[0] : joined;
    return { refusal: "assigned_elsewhere", assignedName: assignee?.display_name ?? null, assigneeInactive: assignee?.active === false };
  }
  return { refusal: null, assignedName: null, assigneeInactive: false };
}
