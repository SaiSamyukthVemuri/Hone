import { readOwnerAgreement } from "@/lib/commercial/owner-agreement";
import { createClient } from "@/lib/supabase/server";
import { billingRuntimeEnabled } from "./plans";
import type { TeamSeats } from "./team-seats";

export async function getOwnerTeamSeats(
  studioId: string,
): Promise<TeamSeats | null> {
  // Constraint: an agreement is returned only while no subscription decides, so its seats come first.
  const agreement = await readOwnerAgreement(studioId);
  if (agreement) return agreement.seats;
  if (!billingRuntimeEnabled(process.env)) return null;
  const db = await createClient();
  const { data, error } = await db.rpc("my_hone_team_seats", {
    p_studio: studioId,
  });
  if (error) throw new Error("Could not load the studio's plan limits.");
  return data ?? null;
}
