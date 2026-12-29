"use server";

import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { checkForecastHistory } from "@/lib/business-analytics/server/monthly-review";

export async function compareFiles(input: string) {
  if (typeof input !== "string" || input.length > 500_000) return null;
  try {
    const raw: unknown = JSON.parse(input);
    return await checkForecastHistory(await getCurrentPractitionerWithStudio(), raw, new Date());
  } catch {
    return null;
  }
}
