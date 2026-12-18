"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { CARE_RECORDED_LIMIT, CARE_SELECTION_LIMIT } from "@/lib/sessions/care-selection";

export type CareSaveResult = { ok: true } | { ok: false; error: string; stale: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STALE = "Care provided on this chart changed elsewhere. Reload, then select and save again.";
const FAILED = "Care provided did not save. Try again.";

function labelList(value: FormDataEntryValue | null, length: number): string[] | null {
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== length) return null;
    return parsed.every((v) => typeof v === "string" && v.length > 0 && v.length <= 200) ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

function uuidList(value: FormDataEntryValue | null, limit: number): string[] | null {
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length > limit) return null;
    return parsed.every((v) => typeof v === "string" && UUID.test(v)) ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

export async function saveCareProvidedAction(formData: FormData): Promise<CareSaveResult> {
  const sessionId = formData.get("session_id");
  const clientId = formData.get("client_id");
  const requestId = formData.get("request_id");
  const seen = uuidList(formData.get("seen"), CARE_RECORDED_LIMIT);
  const add = uuidList(formData.get("add"), CARE_SELECTION_LIMIT);
  const remove = uuidList(formData.get("remove"), CARE_RECORDED_LIMIT);
  const addLabels = add ? labelList(formData.get("add_labels"), add.length) : null;
  if (
    typeof sessionId !== "string" || !UUID.test(sessionId) ||
    typeof clientId !== "string" || !UUID.test(clientId) ||
    typeof requestId !== "string" || !UUID.test(requestId) ||
    !seen || !add || !remove || !addLabels
  ) {
    return { ok: false, error: FAILED, stale: false };
  }

  try {
    await getCurrentPractitionerWithStudio();
  } catch {
    return { ok: false, error: FAILED, stale: false };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_session_care_actions", {
    p_session_id: sessionId,
    p_client_id: clientId,
    p_seen_action_ids: seen,
    p_add_shortcut_ids: add,
    p_add_labels: addLabels,
    p_remove_action_ids: remove,
    p_request_id: requestId,
  });
  if (error) return error.code === "HN409" ? { ok: false, error: STALE, stale: true } : { ok: false, error: FAILED, stale: false };
  const result = (Array.isArray(data) ? data[0]?.result : (data as { result?: string } | null)?.result) as string | undefined;
  if (result === "saved" || result === "already_saved" || result === "unchanged") {
    revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
    revalidatePath(`/clients/${clientId}`);
    return { ok: true };
  }
  if (result === "shortcut_unavailable" || result === "shortcut_changed" || result === "duplicate") return { ok: false, error: STALE, stale: true };
  return { ok: false, error: FAILED, stale: false };
}
