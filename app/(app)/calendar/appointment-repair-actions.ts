"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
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
  type ReplacementChoice,
} from "./appointment-repair-contract";
import { practitionerLabel } from "@/lib/appointments/check-practitioner";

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
    "A fee has already been charged for this appointment.",
  blocked_postcare_sent:
    "Aftercare has already been emailed to this client for this appointment.",
  blocked_postcare_in_flight:
    "Postcare is currently being sent or its send status is unresolved. Refresh before correcting this appointment outcome.",
  blocked_insurance_claim:
    "An insurance claim was prepared for this visit, so it stays finished. Close the claim and book the client again.",
  slot_conflict:
    "That time is now booked by another appointment, so this one cannot be restored.",
  practitioner_inactive:
    "The practitioner on this appointment is no longer on the team. Choose who will see this client, then restore it.",
  invalid_replacement: "That practitioner is not available. Choose another practitioner.",
  not_eligible: "That practitioner does not offer this service. Choose another practitioner.",
  outside_availability: "That practitioner is not working at this appointment's time. Choose another practitioner.",
  practitioner_closed: "That practitioner is not working at this appointment's time. Choose another practitioner.",
  buffer_conflict: "That practitioner has another appointment too close to this one. Choose another practitioner.",
  replacement_not_needed:
    "This appointment changed while you were looking at it. Refresh and try again.",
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
    .select("status, starts_at, practitioner_id")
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

  const { data: blocking, error: blockingErr } = await admin.rpc(
    "appointment_has_blocking_dependents",
    { p_appointment_id: appointmentId, p_studio_id: studioId },
  );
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

  if (new Date(appt.starts_at as string).getTime() <= Date.now()) return { repairable: true };
  const replacement = await replacementChoice(admin, studioId, appt.practitioner_id as string | null);
  if (replacement === "error") return { repairable: false, reason: GENERIC_FAILURE };
  return replacement ? { repairable: true, replacement } : { repairable: true };
}

async function replacementChoice(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
  assigneeId: string | null,
): Promise<ReplacementChoice | null | "error"> {
  const { data, error } = await admin
    .from("practitioners")
    .select("id, display_name, email, active, role")
    .eq("studio_id", studioId);
  if (error) return "error";
  const rows = (data ?? []) as { id: string; display_name: string | null; email: string | null; active: boolean }[];
  const assignee = rows.find((p) => p.id === assigneeId);
  if (assignee?.active === true) return null;
  const label = (p: { display_name: string | null; email: string | null }) =>
    practitionerLabel({ displayName: p.display_name, email: p.email }).name;
  return {
    formerName: assignee ? label(assignee) : "A former practitioner",
    options: rows
      .filter((p) => p.active === true)
      .map((p) => ({ id: p.id, displayName: label(p) }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)),
  };
}

export type RevertAppointmentOutcomeInput = {
  appointmentId: string;
  expectedStatus: RevertibleStatus;
  reason: string;
  replacementPractitionerId?: string;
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
  const replacement = input?.replacementPractitionerId;
  if (replacement !== undefined && !UUID_RE.test(replacement)) {
    return { ok: false, error: REVERT_MESSAGES.invalid_replacement };
  }

  const admin = createAdminClient();
  if (await visitHasSplitMoney(studioId, input.appointmentId, me)) {
    return { ok: false, error: REVERT_MESSAGES.blocked_payment_state };
  }
  const { data, error } = await admin.rpc("revert_appointment_outcome", {
    p_appointment_id: input.appointmentId,
    p_studio_id: studioId,
    p_actor_user_id: actorUserId,
    p_expected_status: input.expectedStatus,
    p_reason: reason,
    ...(replacement !== undefined ? { p_replacement_practitioner_id: replacement } : {}),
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
  expectedNotes: string | null;
};

export type AppointmentNotesSaveResult =
  | { ok: true }
  | { ok: false; error: string; code?: "notes_changed" };

export async function setAppointmentNotesAction(
  input: SetAppointmentNotesInput,
): Promise<AppointmentNotesSaveResult> {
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

  if (
    !UUID_RE.test(input?.appointmentId ?? "") ||
    typeof input.notes !== "string" ||
    (input.expectedNotes !== null && typeof input.expectedNotes !== "string")
  ) {
    return { ok: false, error: GENERIC_FAILURE };
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_appointment_notes_if_current", {
    p_appointment_id: input.appointmentId,
    p_studio_id: studioId,
    p_actor_user_id: actorUserId,
    p_notes: input.notes,
    p_expected_notes: input.expectedNotes,
  });
  if (error) return { ok: false, error: GENERIC_FAILURE };
  if (data === "notes_changed") {
    return {
      ok: false,
      code: "notes_changed",
      error: "Someone saved different notes while you were editing. Your draft was kept.",
    };
  }

  const result = mapSentinel(data, NOTES_MESSAGES);
  if (result.ok) {
    revalidatePath(`/calendar/${input.appointmentId}`);
  }
  return result;
}

export async function loadLatestAppointmentNotesAction(
  appointmentId: string,
): Promise<{ ok: true; notes: string | null } | { ok: false; error: string }> {
  const failure = { ok: false, error: "Could not load the latest saved notes. Try again." } as const;
  if (!UUID_RE.test(appointmentId ?? "")) return failure;

  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (!practitioner.user_id) return failure;

    const supabase = await createClient();
    const { data, error } = await supabase
      .from("appointments")
      .select("notes")
      .eq("id", appointmentId)
      .eq("studio_id", studio.id)
      .maybeSingle<{ notes: string | null }>();
    if (error || !data) return failure;
    return { ok: true, notes: data.notes };
  } catch {
    return failure;
  }
}
