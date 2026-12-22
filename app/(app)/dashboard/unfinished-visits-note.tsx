import Link from "next/link";
import { countUnfinishedVisits, UNFINISHED_VIEW_ALL_HREF } from "@/lib/dashboard/unfinished-visits";

export function unfinishedTotalLabel(total: number, mine = false): string {
  if (mine) return `${total} of your visits not finished`;
  return `${total} ${total === 1 ? "visit" : "visits"} not finished`;
}

export async function UnfinishedVisitsNote({
  studioId,
  nowIso,
  practitionerId = null,
  viewAllHref = UNFINISHED_VIEW_ALL_HREF,
}: {
  studioId: string;
  nowIso: string;
  practitionerId?: string | null;
  viewAllHref?: string;
}) {
  let total: number;
  try {
    total = await countUnfinishedVisits(studioId, nowIso, practitionerId);
  } catch {
    return (
      <p data-testid="unfinished-total-unavailable" className="text-sm text-fg-muted">
        Could not check for unfinished visits. Nothing was changed. Reload to try again.
      </p>
    );
  }
  if (total === 0) return null;
  return (
    <p data-testid="unfinished-total" className="rounded-lg bg-warning-surface px-3 py-2 text-sm text-warning-fg">
      <span className="font-medium">{unfinishedTotalLabel(total, practitionerId !== null)}</span>
      {" · "}
      <Link data-testid="unfinished-view-all" href={viewAllHref} className="inline-flex min-h-6 items-center rounded-sm font-medium underline underline-offset-2 hover:no-underline focus-visible:outline-2">
        View all
      </Link>
      <span className="ml-2 text-xs">The list below shows the most recent only.</span>
    </p>
  );
}
