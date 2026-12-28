import { PendingLink } from "@/components/pending-link";
import { SEGMENT_TRACK, segmentClass } from "@/components/ui/segmented-control";
import type { RosterScope } from "@/lib/dashboard/roster-scope";

export function RosterScopeToggle({
  scope,
  mineHref,
  everyoneHref,
}: {
  scope: RosterScope;
  mineHref: string;
  everyoneHref: string;
}) {
  const options: Array<{ key: RosterScope; label: string; href: string }> = [
    { key: "mine", label: "Mine", href: mineHref },
    { key: "everyone", label: "Everyone", href: everyoneHref },
  ];
  return (
    <nav
      aria-label="Show appointments for"
      data-testid="roster-scope"
      className={`${SEGMENT_TRACK} shrink-0`}
    >
      {options.map((o) => (
        <PendingLink
          key={o.key}
          href={o.href}
          data-scope={o.key}
          aria-current={scope === o.key ? "page" : undefined}
          className={segmentClass(scope === o.key)}
          pendingLabel="Loading…"
        >
          {o.label}
        </PendingLink>
      ))}
    </nav>
  );
}
