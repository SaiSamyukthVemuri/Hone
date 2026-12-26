import "server-only";

import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

export async function hasMultipleActivePractitioners(studioId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("practitioners")
    .select("id")
    .eq("studio_id", studioId)
    .eq("active", true)
    .limit(2);
  if (error) throw new Error(`Failed to load practitioners: ${dbErrorCode(error)}`);
  return (data?.length ?? 0) > 1;
}
