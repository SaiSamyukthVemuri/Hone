import "server-only";

import type { XcellStanding } from "@/lib/machines/enabled-machines";
import { LEGACY_MACHINE_PROFILE_ID } from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { createClient } from "@/lib/supabase/server";

// Constraint: no Senior or Junior has these programmes, so an area that stored one is an xCell area.
export const XCELL_ONLY_PROGRAMMES = ["Picoflash", "Meloflash", "Synchro", "Picoblend", "Evolublend", "Synchroblend"] as const;

const PROGRAMMES = `apilus_modality.in.(${XCELL_ONLY_PROGRAMMES.join(",")})`;
const RECENT_AREAS = 20;
const ENOUGH_VISITS = 5;
type SavedArea = { session_id: string; machine_profile_id: string | null };

// Constraint: beside another machine a stray area is no sign of an xCell; most of the latest must be.
function chartsOnXcell(areas: readonly SavedArea[]): boolean {
  const xcell = areas.filter((a) => a.machine_profile_id === null || a.machine_profile_id === LEGACY_MACHINE_PROFILE_ID || a.machine_profile_id === XCELL_PUR_PROFILE_ID);
  return xcell.length * 2 > areas.length && new Set(xcell.map((a) => a.session_id)).size >= ENOUGH_VISITS;
}

function latestAreas(supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, besideOthers: boolean) {
  const named = besideOthers ? "machine_profile_id.not.is.null" : `machine_profile_id.in.(${LEGACY_MACHINE_PROFILE_ID},${XCELL_PUR_PROFILE_ID})`;
  return supabase
    .from("session_blocks")
    .select("id, session_id, machine_profile_id, sessions!inner(id)")
    .eq("studio_id", studioId)
    .or(`${named},${PROGRAMMES}`)
    .is("deleted_at", null)
    .is("sessions.deleted_at", null)
    .neq("sessions.record_status", "void")
    .order("created_at", { ascending: false })
    .limit(besideOthers ? RECENT_AREAS : 1);
}

// Constraint: a live Pur beside another machine. A failed read is a no, so the practitioner is asked.
export async function readMostlyOnXcell(studioId: string): Promise<boolean> {
  try {
    const saved = await latestAreas(await createClient(), studioId, true);
    return !saved.error && Array.isArray(saved.data) && chartsOnXcell(saved.data);
  } catch {
    return false;
  }
}

// Constraint: one stored area is enough here, because it only confirms an area of the visit that is open.
export async function hasStoredXcellArea(studioId: string): Promise<boolean> {
  try {
    const saved = await latestAreas(await createClient(), studioId, false);
    return !saved.error && Array.isArray(saved.data) && saved.data.length > 0;
  } catch {
    return false;
  }
}

// Constraint: call only when no xCell Pur unit is live. `besideOthers` says that another machine is registered.
export async function readXcellStanding(studioId: string, besideOthers: boolean): Promise<XcellStanding> {
  try {
    const supabase = await createClient();
    const [saved, retired] = await Promise.all([
      latestAreas(supabase, studioId, besideOthers),
      supabase
        .from("studio_machines")
        .select("machine_profile_id")
        .eq("studio_id", studioId)
        .eq("is_unspecified", false)
        .not("retired_at", "is", null),
    ]);
    if (retired.error || !Array.isArray(retired.data)) return "unknown";
    if (retired.data.some((m) => m.machine_profile_id === XCELL_PUR_PROFILE_ID)) return "removed";
    const retiredItsOnlyMachine = !besideOthers && retired.data.length > 0;
    if (saved.error || !Array.isArray(saved.data)) return besideOthers || retiredItsOnlyMachine ? "unknown" : "none";
    if (besideOthers ? chartsOnXcell(saved.data) : saved.data.length > 0) return "used";
    return retiredItsOnlyMachine ? "removed" : "none";
  } catch {
    return "unknown";
  }
}
