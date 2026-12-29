import { retentionReport, type RetentionSnapshot } from "@/lib/crm/retention-report";

import { usableName } from "./named-clients";
import { daysBetween } from "./period";
import type { ClientHistory } from "./visit-metrics";

type ReviewRow = { name: string; daysSince: number; usualDays: number };

export type FollowUpReview = {
  cohorts: ReturnType<typeof retentionReport>["cohorts"];
  unbookedWithoutInterval: number;
  highlights: ReviewRow[];
  total: number;
};

export function buildFollowUpReview({
  studioId, todayLocal, seen, names, histories, future, beyond,
}: {
  studioId: string;
  todayLocal: string;
  seen: Iterable<string>;
  names: ReadonlyMap<string, string>;
  histories: ReadonlyMap<string, ClientHistory>;
  future: ReadonlySet<string>;
  beyond: ReadonlySet<string>;
}): FollowUpReview | null {
  const snapshots: RetentionSnapshot[] = [];
  const review: ReviewRow[] = [];
  let unbookedWithoutInterval = 0;
  for (const clientId of seen) {
    const name = usableName(names.get(clientId));
    if (!name) continue;
    const history = histories.get(clientId);
    if (!history?.lastVisitDate || !clientId.trim()) return null;
    const hasFutureBooking = future.has(clientId);
    snapshots.push({ studioId, clientId, lastVisitDate: history.lastVisitDate, hasFutureBooking });
    if (hasFutureBooking) continue;
    if (!history.averageGapDays.known) {
      unbookedWithoutInterval++;
      continue;
    }
    if (beyond.has(clientId)) {
      review.push({ name, daysSince: daysBetween(history.lastVisitDate, todayLocal), usualDays: history.averageGapDays.value });
    }
  }
  const extraDays = (r: ReviewRow) => r.daysSince - r.usualDays;
  review.sort((a, b) => extraDays(b) - extraDays(a) || a.name.localeCompare(b.name));
  return {
    cohorts: retentionReport(studioId, todayLocal, snapshots).cohorts,
    unbookedWithoutInterval,
    highlights: review.slice(0, 5),
    total: review.length,
  };
}
