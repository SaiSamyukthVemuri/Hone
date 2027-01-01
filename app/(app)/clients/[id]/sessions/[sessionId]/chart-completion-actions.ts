"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export type ChartCompletionResult = { ok: true } | { ok: false; error: string };

const GENERIC = "Couldn't update the chart. Try again.";
const EMPTY_CHART = "Save at least one treatment area before finishing the chart.";
const REASON_NEEDED = "Say why the chart is being reopened.";

function field(formData: FormData, name: string, max: number): string {
  const v = formData.get(name);
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

export async function completeSessionChartAction(formData: FormData): Promise<ChartCompletionResult> {
  const sessionId = field(formData, "session_id", 60);
  const clientId = field(formData, "client_id", 60);
  if (!sessionId || !clientId) return { ok: false, error: GENERIC };
  try {
    await getCurrentPractitionerWithStudio();
  } catch {
    return { ok: false, error: GENERIC };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("complete_session_chart", { p_session_id: sessionId });
  if (error) return { ok: false, error: error.code === "23514" ? EMPTY_CHART : GENERIC };
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath("/dashboard");
  return { ok: true };
}

export async function reopenSessionChartAction(formData: FormData): Promise<ChartCompletionResult> {
  const sessionId = field(formData, "session_id", 60);
  const clientId = field(formData, "client_id", 60);
  const reason = field(formData, "reason", 500);
  if (!sessionId || !clientId) return { ok: false, error: GENERIC };
  if (reason.length < 3) return { ok: false, error: REASON_NEEDED };
  try {
    await getCurrentPractitionerWithStudio();
  } catch {
    return { ok: false, error: GENERIC };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("reopen_session_chart", { p_session_id: sessionId, p_reason: reason });
  if (error) return { ok: false, error: GENERIC };
  revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  revalidatePath("/dashboard");
  return { ok: true };
}
