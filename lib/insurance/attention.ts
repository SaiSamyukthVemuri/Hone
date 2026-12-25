import "server-only";

import { todayInTz } from "@/lib/booking/tz";
import { insuranceAccess, loadVisits } from "./server";
import { addDays, needsAttention } from "./status";

export async function loadAttentionTotal(studioId: string, timezone: string): Promise<number | null> {
  try {
    if (!(await insuranceAccess(studioId)).enabled) return null;
    const today = todayInTz(timezone);
    return (await loadVisits(studioId, { from: today, to: addDays(today, 30) })).filter((v) => v.status === "confirmed" && needsAttention(v.state)).length;
  } catch {
    return null;
  }
}
