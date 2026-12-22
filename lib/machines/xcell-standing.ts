import "server-only";

import type { XcellStanding } from "@/lib/machines/enabled-machines";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { createClient } from "@/lib/supabase/server";

// Constraint: no Senior or Junior has these programmes, so an older area that stored one of them was charted on an xCell.
export const XCELL_ONLY_PROGRAMMES = ["Picoflash", "Meloflash", "Synchro", "Picoblend", "Evolublend", "Synchroblend"] as const;

// Constraint: call only when no xCell Pur unit is live.
export async function readXcellStanding(studioId: string): Promise<XcellStanding> {
  try {
    const supabase = await createClient();
    const [saved, retired] = await Promise.all([
      supabase
        .from("session_blocks")
        .select("id, sessions!inner(id)")
        .eq("studio_id", studioId)
        .or(`machine_profile_id.in.(${LEGACY_MACHINE_PROFILE_ID},${XCELL_PUR_PROFILE_ID}),apilus_modality.in.(${XCELL_ONLY_PROGRAMMES.join(",")})`)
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
    if (retired.data.length > 0) return "removed";
    return saved.data.length > 0 ? "used" : "none";
  } catch {
    return "unknown";
  }
}
