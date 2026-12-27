import { SegmentedControl } from "@/components/ui/segmented-control";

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
  return (
    <SegmentedControl
      kind="links"
      compact
      label="Calendar view"
      current={currentView}
      pendingLabel="Loading view…"
      items={[
        ...(dayHref ? [{ key: "day" as const, label: "Day", href: dayHref, "data-testid": "calendar-view-day" }] : []),
        { key: "week" as const, label: "Week", href: weekHref, "data-testid": "calendar-view-week" },
        { key: "month" as const, label: "Month", href: monthHref, "data-testid": "calendar-view-month" },
      ]}
    />
  );
}
