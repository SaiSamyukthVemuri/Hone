import { PendingLink } from "@/components/pending-link";
import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { ANALYTICS_TABS, TABS_NOT_AVAILABLE_NOTE } from "@/lib/business-analytics/copy";

export const OVERVIEW_PATH = "/financials/analytics";
export const CLIENTS_PATH = "/financials/analytics/clients";
export const SOURCES_PATH = "/financials/analytics/sources";

export function Tabs({ current = "Overview", query = "" }: { current?: "Overview" | "Clients" | "Sources" | "Waitlist" | "Capacity" | "Benchmarks"; query?: string }) {
  const href = (t: string): string | null =>
    t === "Capacity" ? "/dashboard/capacity" :
    t === "Statements" ? "/financials/statement" :
    t === "Overview" ? `${OVERVIEW_PATH}${query}` : t === "Clients" ? `${CLIENTS_PATH}${query}` : t === "Sources" ? `${SOURCES_PATH}${query}` : t === "Waitlist" ? "/financials/analytics/waitlist" : null;
  return (
    <div className="space-y-1">
      <ul className="inline-flex flex-wrap gap-1 rounded-xl bg-surface-sunken p-1 text-sm" aria-label="Analytics sections">
        {ANALYTICS_TABS.map((t) => {
          const link = href(t);
          return (
            <li key={t}>
              {t === current ? (
                <span aria-current="page" className={cx("inline-flex items-center rounded-lg bg-surface px-4 py-2 font-semibold text-fg shadow-[0_1px_3px_#0002]", CONTROL_MIN_TOUCH)}>{t}</span>
              ) : link ? (
                <PendingLink href={link} className={cx("inline-flex items-center rounded-lg px-4 py-2 text-fg-muted hover:text-fg", CONTROL_MIN_TOUCH, FOCUS_RING)}>{t}</PendingLink>
              ) : (
                <span aria-disabled="true" className={cx("inline-flex items-center rounded-lg px-4 py-2 text-fg-muted", CONTROL_MIN_TOUCH)}>{t}<span className="sr-only"> (not available yet)</span></span>
              )}
            </li>
          );
        })}
        {process.env.HONE_BENCHMARKS_ENABLED === "true" && (
          <li>
            {current === "Benchmarks" ? (
              <span aria-current="page" className={cx("inline-flex items-center rounded-lg bg-surface px-4 py-2 font-semibold text-fg shadow-sm", CONTROL_MIN_TOUCH)}>Benchmarks</span>
            ) : (
              <PendingLink href="/financials/analytics/benchmarks" className={cx("inline-flex items-center rounded-lg px-4 py-2 text-fg-muted hover:text-fg", CONTROL_MIN_TOUCH, FOCUS_RING)}>Benchmarks</PendingLink>
            )}
          </li>
        )}
      </ul>
      <p className="text-xs text-fg-muted">{TABS_NOT_AVAILABLE_NOTE}</p>
    </div>
  );
}
