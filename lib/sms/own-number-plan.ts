import type { SupabaseClient } from "@supabase/supabase-js";

const ANSWERS = ["runs", "no_plan", "no_number"] as const;
export type OwnNumberPlan = (typeof ANSWERS)[number] | "unreadable";

// Constraint: for pages and alarms only; the sender itself is refused in the database (0722).
export async function readOwnNumberPlan(admin: SupabaseClient, studioId: string): Promise<OwnNumberPlan> {
  try {
    const { data, error } = await admin.rpc("studio_own_number_plan", { p_studio_id: studioId });
    return error ? "unreadable" : (ANSWERS.find((answer) => answer === data) ?? "unreadable");
  } catch {
    return "unreadable";
  }
}
