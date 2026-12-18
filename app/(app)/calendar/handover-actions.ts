"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import {
  type ActionOutcome,
  HANDOVER_CONFLICT_MESSAGE,
  HANDOVER_GENERIC_FAILURE,
  handoverOutcome,
  isMissingCommand,
} from "@/lib/appointments/handover";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidField(fd: FormData, key: string): string | null {
  const v = fd.get(key);
  return typeof v === "string" && UUID.test(v.trim()) ? v.trim() : null;
}

export async function handOverAppointmentAction(formData: FormData): Promise<ActionOutcome> {
  const appointmentId = uuidField(formData, "appointment_id");
  const targetId = uuidField(formData, "target_practitioner_id");
  const requestKey = uuidField(formData, "request_key");
  const rawExpected = formData.get("expected_practitioner_id");
  const expectedId = uuidField(formData, "expected_practitioner_id");
  if (!appointmentId || !requestKey) return { ok: false, error: HANDOVER_GENERIC_FAILURE };
  if (!targetId) return { ok: false, error: "Choose who will take this appointment." };
  if (!expectedId && typeof rawExpected === "string" && rawExpected.trim() !== "") {
    return { ok: false, error: HANDOVER_GENERIC_FAILURE };
  }

  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false, error: "Inactive practitioners cannot hand over appointments." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("hand_over_appointment", {
    p_appointment_id: appointmentId,
    p_studio_id: studio.id,
    p_target_practitioner_id: targetId,
    p_expected_practitioner_id: expectedId,
    p_request_key: requestKey,
  });
  if (error) {
    console.error(JSON.stringify({ event: "hand_over_appointment_rpc_error", code: dbErrorCode(error) }));
    if (error.code === "23P01") return { ok: false, error: HANDOVER_CONFLICT_MESSAGE };
    if (isMissingCommand(error)) return { ok: false, error: "Handover isn't available yet." };
    return { ok: false, error: HANDOVER_GENERIC_FAILURE };
  }
  const row = (Array.isArray(data) ? data[0] : data) as { result?: string } | null | undefined;
  const outcome = handoverOutcome(row?.result);
  if (outcome.ok) {
    revalidatePath(`/calendar/${appointmentId}`);
    revalidatePath("/calendar");
    revalidatePath("/dashboard");
    revalidatePath("/notifications");
  }
  return outcome;
}
