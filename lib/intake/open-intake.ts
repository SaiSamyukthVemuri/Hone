import type { SupabaseClient } from "@supabase/supabase-js";
import { dbErrorCode } from "@/lib/logging/error-class";

const UNIQUE_VIOLATION = "23505";

export type OpenIntakeRow = {
  studio_id: string;
  client_id: string;
  requested_at?: string;
  requested_by?: string | null;
};

// Security: one open intake per client (0509); a lost creation race returns the winner's row.
export async function openIntake(
  admin: SupabaseClient,
  row: OpenIntakeRow,
): Promise<{ id: string; reused: boolean } | null> {
  const { data: created, error: insertErr } = await admin
    .from("client_intake_forms")
    .insert({ questionnaire_snapshot: null, ...row })
    .select("id")
    .single();
  if (created) return { id: created.id as string, reused: false };
  if (dbErrorCode(insertErr, [UNIQUE_VIOLATION]) !== UNIQUE_VIOLATION) {
    console.error("Failed to create intake:", dbErrorCode(insertErr));
    return null;
  }
  const { data: open, error: readErr } = await admin
    .from("client_intake_forms")
    .select("id")
    .eq("studio_id", row.studio_id)
    .eq("client_id", row.client_id)
    .eq("status", "in_progress")
    .is("deleted_at", null)
    .maybeSingle();
  if (readErr || !open) {
    console.error("Failed to read the open intake after a creation race:", dbErrorCode(readErr));
    return null;
  }
  return { id: open.id as string, reused: true };
}
