import type { IntakeStatus } from "@/lib/types/database";

export function practitionerIntakeReviewHref(clientId: string): string {
  return `/clients/${clientId}/intake`;
}

export type TodayIntakeRow = {
  client_id: string;
  status: IntakeStatus;
  created_at: string;
};

export function selectCurrentIntakeByClient(
  rows: ReadonlyArray<TodayIntakeRow>,
): Map<string, IntakeStatus> {
  const bestAt = new Map<string, string>();
  const out = new Map<string, IntakeStatus>();
  for (const row of rows) {
    const current = bestAt.get(row.client_id);
    if (current !== undefined && row.created_at <= current) continue;
    bestAt.set(row.client_id, row.created_at);
    out.set(row.client_id, row.status);
  }
  return out;
}

export type TodayIntakeAction = {
  label: "Review intake";
  href: string;
};

export function resolveTodayIntakeAction(input: {
  status: IntakeStatus | null;
  clientId: string;
}): TodayIntakeAction | null {
  if (input.status !== "submitted" && input.status !== "reviewed") return null;
  return {
    label: "Review intake",
    href: practitionerIntakeReviewHref(input.clientId),
  };
}
