import "server-only";

import type { XcellStanding } from "@/lib/machines/enabled-machines";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { createClient } from "@/lib/supabase/server";

// Constraint: call only when no unit is registered; a retired xCell outweighs anything charted before it.
export async function readXcellStanding(studioId: string): Promise<XcellStanding> {
  try {
    const supabase = await createClient();
    const [saved, retired] = await Promise.all([
      supabase
        .from("session_blocks")
        .select("id, sessions!inner(id)")
        .eq("studio_id", studioId)
        .in("machine_profile_id", [LEGACY_MACHINE_PROFILE_ID, XCELL_PUR_PROFILE_ID])
        .is("deleted_at", null)
        .is("sessions.deleted_at", null)
        .neq("sessions.record_status", "void")
        .limit(1),
      supabase
        .from("studio_machines")
        .select("id")
        .eq("studio_id", studioId)
        .eq("machine_profile_id", XCELL_PUR_PROFILE_ID)
        .eq("is_unspecified", false)
        .not("retired_at", "is", null)
        .limit(1),
    ]);
    if (saved.error || retired.error || !Array.isArray(saved.data) || !Array.isArray(retired.data)) return "unknown";
    return retired.data.length === 0 && saved.data.length > 0 ? "used" : "none";
  } catch {
    return "unknown";
  }
}
