import "server-only";
import { checkSameDay, type SameDayDecision, type SameDayInput } from "@/lib/booking/same-day";
import { createClient } from "@/lib/supabase/server";

export async function editSameDayGate(input: Omit<SameDayInput, "audience">): Promise<SameDayDecision> {
  const db = await createClient().catch(() => null);
  return db ? checkSameDay(db, { ...input, audience: "staff" }) : { kind: "proceed" };
}
