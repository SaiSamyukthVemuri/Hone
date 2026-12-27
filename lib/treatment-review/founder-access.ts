import "server-only";
import { parseAdminUserIds } from "@/lib/admin";

export function isMetricsFounder(userId: string) {
  const ids = process.env.HONE_METRICS_FOUNDER_IDS;
  if (process.env.NEXT_PUBLIC_HONE_TREATMENT_REVIEW !== "1" || !ids) return false;
  const allowed = parseAdminUserIds(ids);
  return allowed.length === ids.split(",").length && allowed.includes(userId.toLowerCase());
}
