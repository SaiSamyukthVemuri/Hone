import { PendingLink } from "@/components/pending-link";
import { SEGMENT_TRACK, segmentClass } from "@/components/ui/segmented-control";
import { ANALYTICS_TABS, TABS_NOT_AVAILABLE_NOTE } from "@/lib/business-analytics/copy";

export const OVERVIEW_PATH = "/financials/analytics";
export const CLIENTS_PATH = "/financials/analytics/clients";
export const SOURCES_PATH = "/financials/analytics/sources";

export function Tabs({ current = "Overview", query = "" }: { current?: "Overview" | "Clients" | "Sources" | "Waitlist" | "Capacity"; query?: string }) {
  const href = (t: string): string | null =>
    t === "Capacity" ? "/dashboard/capacity" :
    t === "Statements" ? "/financials/statement" :
    t === "Overview" ? `${OVERVIEW_PATH}${query}` : t === "Clients" ? `${CLIENTS_PATH}${query}` : t === "Sources" ? `${SOURCES_PATH}${query}` : t === "Waitlist" ? "/financials/analytics/waitlist" : null;
  return (
    <div className="space-y-1">
      <ul className={SEGMENT_TRACK} aria-label="Analytics sections">
        {ANALYTICS_TABS.map((t) => {
          const link = href(t);
          return (
            <li key={t}>
              {t === current ? (
                <span aria-current="page" className={segmentClass(true)}>{t}</span>
              ) : link ? (
                <PendingLink href={link} className={segmentClass(false)}>{t}</PendingLink>
              ) : (
                <span aria-disabled="true" className="inline-flex min-h-[44px] items-center px-3 text-sm text-fg-muted pointer-fine:min-h-9">{t}<span className="sr-only"> (not available yet)</span></span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-fg-muted">{TABS_NOT_AVAILABLE_NOTE}</p>
    </div>
  );
}
