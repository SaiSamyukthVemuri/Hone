import { PendingLink } from "@/components/pending-link";
import type { RosterScope } from "@/lib/dashboard/roster-scope";

const SEGMENT =
  "inline-flex min-h-[44px] items-center justify-center rounded-md px-3 text-sm font-medium pointer-fine:min-h-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
const ACTIVE = " bg-surface text-fg shadow-sm dark:bg-neutral-100 dark:text-neutral-900";
const IDLE = " text-fg-muted hover:text-fg dark:text-neutral-200 dark:hover:bg-neutral-800";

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
      className="inline-flex shrink-0 gap-0.5 rounded-lg bg-neutral-100 p-0.5 dark:bg-neutral-900"
    >
      {options.map((o) => (
        <PendingLink
          key={o.key}
          href={o.href}
          data-scope={o.key}
          aria-current={scope === o.key ? "page" : undefined}
          className={SEGMENT + (scope === o.key ? ACTIVE : IDLE)}
          pendingLabel="Loading…"
        >
          {o.label}
        </PendingLink>
      ))}
    </nav>
  );
}
