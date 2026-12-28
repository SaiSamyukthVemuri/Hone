import { PendingLink } from "@/components/pending-link";
import { CONTROL_MIN_TOUCH, FOCUS_RING, cx } from "@/components/ui/control-base";
import { ANALYTICS_TABS } from "@/lib/business-analytics/copy";

export const OVERVIEW_PATH = "/financials/analytics";
export const CLIENTS_PATH = "/financials/analytics/clients";
export const SOURCES_PATH = "/financials/analytics/sources";

export function Tabs({ current = "Overview", query = "" }: { current?: "Overview" | "Clients" | "Sources" | "Waitlist" | "Capacity"; query?: string }) {
  const routes = {
    Overview: OVERVIEW_PATH + query,
    Clients: CLIENTS_PATH + query,
    Sources: SOURCES_PATH + query,
    Capacity: "/dashboard/capacity",
    Statements: "/financials/statement",
    Waitlist: "/financials/analytics/waitlist",
  };
  const tab = cx("inline-flex items-center rounded-lg px-4 py-2", CONTROL_MIN_TOUCH);
  return (
    <ul className="inline-flex flex-wrap gap-1 rounded-xl bg-surface-sunken p-1 text-sm" aria-label="Analytics sections">
      {ANALYTICS_TABS.map(section => (
        <li key={section}>
          {section === current ? (
            <span aria-current="page" className={cx(tab, "bg-surface text-fg")}>{section}</span>
          ) : (
            <PendingLink href={routes[section]} className={cx(tab, "text-fg-muted hover:text-fg", FOCUS_RING)}>{section}</PendingLink>
          )}
        </li>
      ))}
    </ul>
  );
}
