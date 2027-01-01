"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { MANUAL_FEE_CHARGE_REASONS } from "@/lib/billing/manual-fee-types";
import { expireStalePreparedCharges } from "@/lib/billing/prepared-charge-expiry";
import { visitHasSplitMoney } from "@/lib/billing/visit-payments";
import {
  REVERTIBLE_STATUSES,
  MIN_REPAIR_REASON_LENGTH,
  MAX_APPOINTMENT_NOTES_LENGTH,
  REPAIR_WINDOW_MS,
  BASELINE_ACTION,
  type RevertibleStatus,
  type RepairResult,
  type AppointmentRepairState,
} from "./appointment-repair-contract";
import { ARCHIVED_CLIENT_BOOKING_MESSAGE, isArchivedClient } from "@/lib/clients/archive-guard";

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const GENERIC_FAILURE = "Something went wrong. Please refresh and try again.";

const REVERT_MESSAGES: Record<string, string> = {
  not_a_member: "You do not have access to this appointment.",
  not_owner: "Only the studio owner can correct an appointment outcome.",
  appointment_not_found: "This appointment could not be found.",
  not_terminal: "This appointment does not have an outcome to correct.",
  status_mismatch:
    "This appointment changed while you were looking at it. Refresh and try again.",
  reason_too_short: `Please give a reason of at least ${MIN_REPAIR_REASON_LENGTH} characters.`,
  no_audit_baseline:
    "This appointment has no recorded outcome history, so it cannot be corrected here.",
  repair_window_expired:
    "Outcomes can only be corrected within 72 hours. Please contact support.",
  blocked_rescheduled:
    "This appointment was rescheduled to a later booking, so restoring it would create a duplicate.",
  blocked_linked_session:
    "A treatment record is linked to this appointment, so its outcome cannot be changed.",
  blocked_payment_state:
    "A payment, or a payment bill, already exists for this appointment, so its outcome cannot be changed here. Use Manage payments.",
  blocked_manual_fee:
    "This visit has a cancellation or no-show fee, so its outcome cannot be changed. If this page lets you cancel, close or fully refund the fee, do that first. If it is still being processed, wait. If this message stays, contact support.",
  blocked_postcare_sent:
    "Aftercare has already been emailed to this client for this appointment.",
  blocked_postcare_in_flight:
    "Postcare is currently being sent or its send status is unresolved. Refresh before correcting this appointment outcome.",
  slot_conflict:
    "That time is now booked by another appointment, so this one cannot be restored.",
};

const NOTES_MESSAGES: Record<string, string> = {
  not_a_member: "You do not have access to this appointment.",
  appointment_not_found: "This appointment could not be found.",
  notes_too_long: `Notes must be ${MAX_APPOINTMENT_NOTES_LENGTH} characters or fewer.`,
};

function mapSentinel(
  code: unknown,
  table: Record<string, string>,
): RepairResult {
  if (code === "ok") return { ok: true };
  if (typeof code === "string" && code in table) {
    return { ok: false, error: table[code] };
  }
  return { ok: false, error: GENERIC_FAILURE };
}

export async function loadAppointmentRepairStateAction(
  appointmentId: string,
): Promise<AppointmentRepairState> {
  let studioId: string;
  let me: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>["practitioner"];
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    me = practitioner;
  } catch {
    return { repairable: false, reason: REVERT_MESSAGES.not_a_member };
  }
  if (!UUID_RE.test(appointmentId ?? "")) {
    return { repairable: false, reason: GENERIC_FAILURE };
  }

  const admin = createAdminClient();

  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .select("status")
    .eq("id", appointmentId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (apptErr) return { repairable: false, reason: GENERIC_FAILURE };
  if (!appt) {
    return { repairable: false, reason: REVERT_MESSAGES.appointment_not_found };
  }

  const status = appt.status as RevertibleStatus;
  if (!REVERTIBLE_STATUSES.includes(status)) {
    return { repairable: false, reason: REVERT_MESSAGES.not_terminal };
  }

  const readBlocking = () =>
    admin.rpc("appointment_has_blocking_dependents", { p_appointment_id: appointmentId, p_studio_id: studioId });
  let { data: blocking, error: blockingErr } = await readBlocking();
  if (!blockingErr && blocking === "manual_fee" && me.role === "owner") {
    // Constraint: an expired prepared fee has no cancel button, so close it or it blocks the undo for good.
    const closed = await Promise.all(
      MANUAL_FEE_CHARGE_REASONS.map((chargeReason) => expireStalePreparedCharges(admin, { studioId, appointmentId, chargeReason })),
    );
    if (closed.some((c) => c.ok && c.expired > 0)) ({ data: blocking, error: blockingErr } = await readBlocking());
  }
  if (blockingErr) return { repairable: false, reason: GENERIC_FAILURE };
  if (typeof blocking === "string" && blocking.length > 0) {
    return {
      repairable: false,
      reason: REVERT_MESSAGES[`blocked_${blocking}`] ?? GENERIC_FAILURE,
    };
  }

  if (await visitHasSplitMoney(studioId, appointmentId, me)) {
    return { repairable: false, reason: REVERT_MESSAGES.blocked_payment_state };
  }

  const { data: baseline, error: baselineErr } = await admin
    .from("appointment_audit")
    .select("created_at")
    .eq("appointment_id", appointmentId)
    .eq("action", BASELINE_ACTION[status])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (baselineErr) return { repairable: false, reason: GENERIC_FAILURE };
  if (!baseline) {
    return { repairable: false, reason: REVERT_MESSAGES.no_audit_baseline };
  }

  const elapsed = Date.now() - new Date(baseline.created_at as string).getTime();
  if (!Number.isFinite(elapsed) || elapsed > REPAIR_WINDOW_MS) {
    return { repairable: false, reason: REVERT_MESSAGES.repair_window_expired };
  }

  return { repairable: true };
}

export type RevertAppointmentOutcomeInput = {
  appointmentId: string;
  expectedStatus: RevertibleStatus;
  reason: string;
};

export async function revertAppointmentOutcomeAction(
  input: RevertAppointmentOutcomeInput,
): Promise<RepairResult> {
  let studioId: string;
  let actorUserId: string | null;
  let me: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>["practitioner"];
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    actorUserId = practitioner.user_id;
    me = practitioner;
  } catch {
    return { ok: false, error: GENERIC_FAILURE };
  }
  if (!actorUserId) return { ok: false, error: GENERIC_FAILURE };

  if (!UUID_RE.test(input?.appointmentId ?? "")) {
    return { ok: false, error: GENERIC_FAILURE };
  }
  if (!REVERTIBLE_STATUSES.includes(input?.expectedStatus)) {
    return { ok: false, error: GENERIC_FAILURE };
  }
  const reason = typeof input?.reason === "string" ? input.reason : "";

  const admin = createAdminClient();
  if (await visitHasSplitMoney(studioId, input.appointmentId, me)) {
    return { ok: false, error: REVERT_MESSAGES.blocked_payment_state };
  }
  const { data: visit, error: visitErr } = await admin
    .from("appointments")
    .select("starts_at, client:clients!appointments_client_same_studio_fk(archived_at)")
    .eq("id", input.appointmentId)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (visitErr) return { ok: false, error: GENERIC_FAILURE };
  if (visit && isArchivedClient(visit.client) && Date.parse(visit.starts_at) > Date.now()) {
    return { ok: false, error: ARCHIVED_CLIENT_BOOKING_MESSAGE };
  }
  const { data, error } = await admin.rpc("revert_appointment_outcome", {
    p_appointment_id: input.appointmentId,
    p_studio_id: studioId,
    p_actor_user_id: actorUserId,
    p_expected_status: input.expectedStatus,
    p_reason: reason,
  });
  if (error) return { ok: false, error: GENERIC_FAILURE };

  const result = mapSentinel(data, REVERT_MESSAGES);
  if (result.ok) {
    revalidatePath(`/calendar/${input.appointmentId}`);
    revalidatePath("/calendar");
  }
  return result;
}

export type SetAppointmentNotesInput = {
  appointmentId: string;
  notes: string;
};

export async function setAppointmentNotesAction(
  input: SetAppointmentNotesInput,
): Promise<RepairResult> {
  let studioId: string;
  let actorUserId: string | null;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    actorUserId = practitioner.user_id;
  } catch {
    return { ok: false, error: GENERIC_FAILURE };
  }
  if (!actorUserId) return { ok: false, error: GENERIC_FAILURE };

  if (!UUID_RE.test(input?.appointmentId ?? "")) {
    return { ok: false, error: GENERIC_FAILURE };
  }
  const notes = typeof input?.notes === "string" ? input.notes : "";

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_appointment_notes", {
    p_appointment_id: input.appointmentId,
    p_studio_id: studioId,
    p_actor_user_id: actorUserId,
    p_notes: notes,
  });
  if (error) return { ok: false, error: GENERIC_FAILURE };

  const result = mapSentinel(data, NOTES_MESSAGES);
  if (result.ok) {
    revalidatePath(`/calendar/${input.appointmentId}`);
  }
  return result;
}
