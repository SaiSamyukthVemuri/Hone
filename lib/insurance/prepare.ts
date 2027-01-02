import type { Code } from "./server";
import type { ClaimLine } from "./claims";

// Constraint: codes are the owner's own. Units are filled in only when the charted minutes divide exactly.
export function suggestedLines(codes: readonly Code[], visit: { serviceId: string | null; minutes: number | null }): ClaimLine[] {
  const forService = codes.filter((c) => c.code && c.service_id && c.service_id === visit.serviceId);
  const picked = forService.length > 0 ? forService : codes.filter((c) => c.code && !c.service_id);
  return picked.slice(0, 12).map((c) => {
    const each = c.minutes ? Number(c.minutes) : 0;
    const units = each === 0 ? 1 : visit.minutes && visit.minutes % each === 0 ? visit.minutes / each : null;
    return { code: c.code, ...(c.text ? { text: c.text } : {}), ...(units && units <= 999 ? { units: String(units) } : {}) };
  });
}
