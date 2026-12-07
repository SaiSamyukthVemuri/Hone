import { createClient } from "@/lib/supabase/server";
import type { ClientPersonalNotes } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

export async function getClientPersonalNotes(
  studioId: string,
  clientId: string,
): Promise<ClientPersonalNotes | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("client_personal_notes")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) {
    throw new Error(
      `Failed to load client personal notes: ${dbErrorCode(error)}`,
    );
  }
  return (data ?? null) as ClientPersonalNotes | null;
}
