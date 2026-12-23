import { PendingLink } from "@/components/pending-link";

export function CalendarViewToggle({
  currentView,
  weekHref,
  monthHref,
  dayHref,
}: {
  currentView: "day" | "week" | "month";
  weekHref: string;
  monthHref: string;
  dayHref?: string;
}) {
  const tabs: ReadonlyArray<{
    value: "day" | "week" | "month";
    label: string;
    href: string;
  }> = [
    ...(dayHref ? [{ value: "day" as const, label: "Day", href: dayHref }] : []),
    { value: "week", label: "Week", href: weekHref },
    { value: "month", label: "Month", href: monthHref },
  ];
  return (
    <nav
      aria-label="Calendar view"
      className="flex w-fit gap-1 rounded-md border border-neutral-200 bg-neutral-50 p-1 text-sm dark:border-neutral-800 dark:bg-neutral-900"
    >

      {tabs.map((tab) => {
        const active = tab.value === currentView;
        return (
          <PendingLink
            key={tab.value}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            data-testid={`calendar-view-${tab.value}`}
            pendingLabel="Loading view…"
            className={
              active
                ? "inline-flex items-center min-h-11 pointer-fine:min-h-0 rounded-md bg-white px-3 py-1 font-medium text-neutral-900 shadow-sm dark:bg-neutral-950 dark:text-neutral-100"
                : "inline-flex items-center min-h-11 pointer-fine:min-h-0 rounded-md px-3 py-1 text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
            }
          >
            {tab.label}
          </PendingLink>
        );
      })}
    </nav>
  );
}
