import type { TreatmentPlan } from "@/lib/types/database";

export function resolveTreatmentAreas(
  plan: Pick<TreatmentPlan, "treatment_areas" | "primary_area">,
  opts: { max?: number } = {},
): string[] {
  const max = opts.max ?? 12;
  if (plan.treatment_areas && plan.treatment_areas.length > 0) {
    return plan.treatment_areas.slice(0, max);
  }
  const legacy = plan.primary_area?.trim();
  if (legacy) return [legacy].slice(0, max);
  return [];
}

export function formatTimelineMonths(
  minMonths: number | null,
  maxMonths: number | null,
): string | null {
  if (minMonths == null && maxMonths == null) return null;
  if (minMonths != null && maxMonths != null) {
    if (minMonths === maxMonths) {
      return `About ${minMonths} ${minMonths === 1 ? "month" : "months"}`;
    }
    return `${minMonths} to ${maxMonths} months`;
  }
  if (minMonths != null) {
    return `At least ${minMonths} ${minMonths === 1 ? "month" : "months"}`;
  }
  return `About ${maxMonths} ${maxMonths === 1 ? "month" : "months"}`;
}
