import { PendingLink } from "@/components/pending-link";
import type { RosterScope } from "@/lib/dashboard/roster-scope";

// HON-48 B1: "Mine / Everyone". Server-rendered links, like the day navigation beside it: the choice is in the URL, Back works,
// and no client-side state exists. It changes what is SHOWN, never what is read (lib/dashboard/roster-scope.ts).
// PendingLink, like the day navigation: a query-only navigation re-renders the same route, so no loading boundary shows and the
// tapped segment must acknowledge the tap itself.

const SEGMENT =
  "inline-flex min-h-[44px] items-center justify-center px-3 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
const ACTIVE = " bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900";
const IDLE = " text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800";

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
      className="inline-flex shrink-0 overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700"
    >
      {options.map((o, i) => (
        <PendingLink
          key={o.key}
          href={o.href}
          data-scope={o.key}
          aria-current={scope === o.key ? "page" : undefined}
          className={SEGMENT + (scope === o.key ? ACTIVE : IDLE) + (i > 0 ? " border-l border-neutral-300 dark:border-neutral-700" : "")}
          pendingLabel="Loading…"
        >
          {o.label}
        </PendingLink>
      ))}
    </nav>
  );
}
