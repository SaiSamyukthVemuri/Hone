import Link from "next/link";
import { countUnfinishedVisits, UNFINISHED_VIEW_ALL_HREF } from "@/lib/dashboard/unfinished-visits";

// HON-45: the dashboard's honest total for charted-but-unfinished visits. The attention list below is a short preview; this line
// says how many exist (an exact studio-scoped count, never capped) and links to the full paginated list. A failed read says so.
export function unfinishedTotalLabel(total: number, mine = false): string {
  // "1 of your visits", never "1 of your visit": the partitive always takes the plural.
  if (mine) return `${total} of your visits not finished`;
  return `${total} ${total === 1 ? "visit" : "visits"} not finished`;
}

// HON-48 B1: `practitionerId` narrows the count to that practitioner's own visits (Mine); `viewAllHref` keeps the choice on the
// full list. Without them it is the studio's total, as before.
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
      <p data-testid="unfinished-total-unavailable" className="text-sm text-neutral-600 dark:text-neutral-300">
        Could not check for unfinished visits. Nothing was changed. Reload to try again.
      </p>
    );
  }
  if (total === 0) return null;
  return (
    <p data-testid="unfinished-total" className="rounded-md bg-neutral-50 px-3 py-2 text-sm text-neutral-700 dark:bg-neutral-900 dark:text-neutral-200">
      <span className="font-medium">{unfinishedTotalLabel(total, practitionerId !== null)}</span>
      {" · "}
      <Link data-testid="unfinished-view-all" href={viewAllHref} className="underline underline-offset-2">
        View all
      </Link>
      <span className="ml-2 text-xs text-neutral-500">The list below shows the most recent only.</span>
    </p>
  );
}
