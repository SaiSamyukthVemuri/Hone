"use server";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { checkForecastHistory } from "@/lib/business-analytics/server/monthly-review";

export async function compareFiles(input: string) {
  if (typeof input !== "string" || input.length > 500_000) return null;
  try {
    const identity = await getCurrentPractitionerWithStudio();
    const { practitioner, studio } = identity;
    if (practitioner.role !== "owner" || !practitioner.active || practitioner.studio_id !== studio.id) return null;
    const raw: unknown = JSON.parse(input);
    return await checkForecastHistory(identity, raw, new Date());
  } catch {
    return null;
  }
}
