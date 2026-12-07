export type FinishChartingState = "charted" | "empty";

export type FinishAftercareState = "recorded" | "not_marked";

export type FinishCompletionState =
  | { kind: "unlinked" }
  // Linked, confirmed, but the appointment has not STARTED yet.
  // B6: renamed from before_end, explicit completion waits for the START.
  | { kind: "before_start"; startsAt: string }
  // Linked, confirmed, and already STARTED: the completion action is offered.
  // It need not have ended: the practitioner decides treatment is finished.
  | { kind: "ready"; appointmentId: string; startsAt: string }
  | { kind: "completed" }
  | { kind: "cancelled" }
  | { kind: "no_show" };

export type FinishPostcareState =
  | { kind: "unlinked" }
  // The client has no email on file.
  | { kind: "no_client_email" }
  // The studio has not written its aftercare text yet.
  | { kind: "not_configured"; isOwner: boolean }
  // A fresh claim with no outcome yet.
  | { kind: "sending" }
  // Provider handed off. `sentAt` is the provider-confirmed timestamp.
  | { kind: "sent"; sentAt: string; attempts: number }
  // The last attempt failed. Retry is explicit.
  | { kind: "failed"; attempts: number }
  // Never sent, and sendable.
  | { kind: "not_sent"; requiresConsultationConfirmation: boolean };

export type FinishAppointmentInput = {
  chartedBlockCount: number;
  aftercareExplainedAt: string | null;
  appointment: {
    id: string;
    status: string;
    startsAt: string | null;
    endsAt: string | null;
  } | null;
  clientEmail: string | null;
  postcareConfigured: boolean;
  isOwner: boolean;
  postcareSentAt: string | null;
  postcareFailedAt: string | null;
  postcareClaimedAt: string | null;
  postcareSendAttempts: number;
  serviceModality: string | null;
  nowMs: number;
};

export type FinishAppointmentState = {
  charting: FinishChartingState;
  aftercare: FinishAftercareState;
  completion: FinishCompletionState;
  postcare: FinishPostcareState;
  isUnlinked: boolean;
};

const STALE_CLAIM_MS = 5 * 60_000;

function resolveCompletion(
  input: FinishAppointmentInput,
): FinishCompletionState {
  const appt = input.appointment;
  if (!appt) return { kind: "unlinked" };
  switch (appt.status) {
    case "completed":
      return { kind: "completed" };
    case "cancelled":
      return { kind: "cancelled" };
    case "no_show":
      return { kind: "no_show" };
    default:
      break;
  }
  const startsAtMs = appt.startsAt ? new Date(appt.startsAt).getTime() : Number.NaN;
  if (!Number.isFinite(startsAtMs) || startsAtMs > input.nowMs) {
    return { kind: "before_start", startsAt: appt.startsAt ?? "" };
  }
  return { kind: "ready", appointmentId: appt.id, startsAt: appt.startsAt ?? "" };
}

function resolvePostcare(input: FinishAppointmentInput): FinishPostcareState {
  if (!input.appointment) return { kind: "unlinked" };
  if (input.postcareSentAt) {
    return {
      kind: "sent",
      sentAt: input.postcareSentAt,
      attempts: input.postcareSendAttempts,
    };
  }
  if (input.postcareFailedAt) {
    return { kind: "failed", attempts: input.postcareSendAttempts };
  }
  const claimedMs = input.postcareClaimedAt
    ? new Date(input.postcareClaimedAt).getTime()
    : Number.NaN;
  if (
    Number.isFinite(claimedMs) &&
    input.nowMs - claimedMs < STALE_CLAIM_MS
  ) {
    return { kind: "sending" };
  }
  if (!input.clientEmail || input.clientEmail.trim() === "") {
    return { kind: "no_client_email" };
  }
  if (!input.postcareConfigured) {
    return { kind: "not_configured", isOwner: input.isOwner };
  }
  return {
    kind: "not_sent",
    requiresConsultationConfirmation: input.serviceModality === "consultation",
  };
}

export function resolveFinishAppointmentState(
  input: FinishAppointmentInput,
): FinishAppointmentState {
  return {
    charting: input.chartedBlockCount > 0 ? "charted" : "empty",
    aftercare: input.aftercareExplainedAt ? "recorded" : "not_marked",
    completion: resolveCompletion(input),
    postcare: resolvePostcare(input),
    isUnlinked: input.appointment == null,
  };
}

export function chartingLabel(state: FinishChartingState): string {
  return state === "charted" ? "Charting recorded" : "No treatment charted yet";
}

export function aftercareLabel(state: FinishAftercareState): string {
  return state === "recorded" ? "Recorded" : "Not marked";
}

export function completionLabel(state: FinishCompletionState): string {
  switch (state.kind) {
    case "unlinked":
      return "No booked appointment linked";
    case "before_start":
      return "Available once the appointment has started";
    case "ready":
      return "Ready to mark completed";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    case "no_show":
      return "No-show";
  }
}

export function postcareLabel(state: FinishPostcareState): string {
  switch (state.kind) {
    case "unlinked":
      return "No booked appointment linked";
    case "no_client_email":
      return "Postcare unavailable: no client email";
    case "not_configured":
      return "Postcare email is not configured yet";
    case "sending":
      return "Sending…";
    case "sent":
      return "Postcare sent";
    case "failed":
      return "Postcare send failed";
    case "not_sent":
      return "Not sent yet";
  }
}

export const AUTO_POSTCARE_NOTE =
  "Postcare will be sent automatically when you mark this completed (studio setting). Charging is separate and is never done here.";

export type AutoPostcareEligibility = { ok: true } | { ok: false; reason: string };

const SKIPPED_TAIL = " Use Send postcare after finishing if you want to send it. Charging is separate and is never done here.";
const SKIPPED_BY_REASON: Record<string, string> = {
  skipped_consultation: "Postcare isn't sent automatically for this visit: it is a consultation.",
  skipped_no_email: "Postcare isn't sent automatically for this visit: the client has no email address on file.",
  skipped_no_aftercare: "Postcare isn't sent automatically for this visit: no aftercare text is set in your postcare settings.",
};
const SKIPPED_GENERIC = "Postcare isn't sent automatically for this visit.";

export function autoPostcareNote(
  deliveryMode: string | null | undefined,
  completionKind: FinishCompletionState["kind"],
  eligibility: AutoPostcareEligibility,
): string | null {
  if (deliveryMode !== "auto_on_complete") return null;
  if (completionKind !== "ready" && completionKind !== "before_start") return null;
  if (eligibility.ok) return AUTO_POSTCARE_NOTE;
  return (SKIPPED_BY_REASON[eligibility.reason] ?? SKIPPED_GENERIC) + SKIPPED_TAIL;
}
