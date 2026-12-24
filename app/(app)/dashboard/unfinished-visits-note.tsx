import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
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
    <p data-testid="unfinished-total" className="flex flex-wrap items-center justify-between gap-x-3 text-sm text-fg">
      {unfinishedTotalLabel(total, practitionerId !== null)}
      <Link data-testid="unfinished-view-all" href={viewAllHref} className={buttonClasses({ variant: "quiet", size: "sm", className: "-mr-3" })}>
        View all
      </Link>
    </p>
  );
}
