"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { LINK_CHART_FAILED, linkChartOutcome, type LinkChartOutcome } from "@/lib/sessions/link-chart-to-visit";

const field = (formData: FormData, name: string): string | null => {
  const v = formData.get(name);
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
};

export async function linkChartToVisitAction(_prev: LinkChartOutcome | null, formData: FormData): Promise<LinkChartOutcome> {
  const clientId = field(formData, "client_id");
  const sessionId = field(formData, "session_id");
  const appointmentId = field(formData, "appointment_id");
  if (!clientId || !sessionId || !appointmentId) return { ok: false, error: LINK_CHART_FAILED };

  const ctx = await getCurrentPractitionerWithStudio();
  if (ctx.practitioner.role !== "owner") return linkChartOutcome("not_owner");

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("link_chart_to_appointment", {
    p_studio_id: ctx.studio.id,
    p_session_id: sessionId,
    p_appointment_id: appointmentId,
  });
  if (error) return { ok: false, error: LINK_CHART_FAILED };
  const outcome = linkChartOutcome(data);
  if (outcome.ok) revalidatePath(`/clients/${clientId}/sessions/${sessionId}`);
  return outcome;
}
