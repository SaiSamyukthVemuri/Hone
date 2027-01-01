import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { INTERACTIVE_ROW, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { StatusPill } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { practitionerFilterForScope, resolveRosterScope, rosterScopeParam, type RosterScope } from "@/lib/dashboard/roster-scope";
import { hasMultipleActivePractitioners } from "../has-multiple-active-practitioners";
import { RosterScopeToggle } from "../roster-scope-toggle";
import { loadUnfinishedPage, parseUnfinishedPage, UNFINISHED_VIEW_ALL_HREF } from "@/lib/dashboard/unfinished-visits";
import { unfinishedTotalLabel } from "../unfinished-visits-note";

export const dynamic = "force-dynamic";

function fmt(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}

export default async function UnfinishedVisitsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[]; who?: string | string[] }>;
}) {
  const { studio, practitioner } = await requirePractitionerWithStudio();
  const isOwner = practitioner.role === "owner";
  const sp = await searchParams;
  const page = parseUnfinishedPage(sp.page);
  const scope = resolveRosterScope(sp.who, { isOwner });
  const who = rosterScopeParam(scope, { isOwner });
  const mine = scope === "mine";
  const teamPromise = hasMultipleActivePractitioners(studio.id).catch(() => false);
  let result: Awaited<ReturnType<typeof loadUnfinishedPage>> | null = null;
  try {
    result = await loadUnfinishedPage(studio.id, new Date().toISOString(), page, practitionerFilterForScope(scope, practitioner.id));
  } catch {
    result = null;
  }
  const team = await teamPromise;
  const query = (p: number | null, w: string | null) => {
    const params = new URLSearchParams();
    if (p !== null && p > 1) params.set("page", String(p));
    if (w) params.set("who", w);
    const q = params.toString();
    return q ? `${UNFINISHED_VIEW_ALL_HREF}?${q}` : UNFINISHED_VIEW_ALL_HREF;
  };
  const href = (p: number) => query(p, who);
  const scopeHref = (s: RosterScope) => query(null, rosterScopeParam(s, { isOwner }));
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6">
      <p className="text-sm"><Link href={who ? `/dashboard?who=${who}` : "/dashboard"} className={cx("inline-flex min-h-11 items-center text-fg-muted pointer-fine:min-h-8", TEXT_LINK_FEEDBACK)}>Back to dashboard</Link></p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{mine ? "Your visits not finished" : "Visits not finished"}</h1>
        {team && <RosterScopeToggle scope={scope} mineHref={scopeHref("mine")} everyoneHref={scopeHref("everyone")} />}
      </div>
      {result === null ? (
        <p role="alert" data-testid="unfinished-list-unavailable" className="mt-4 rounded-lg bg-danger-surface px-4 py-3 text-sm text-danger-fg">Could not load the list. Nothing was changed. Reload to try again.</p>
      ) : result.total === 0 ? (
        <p data-testid="unfinished-list-empty" className="mt-4 flex items-center gap-3 rounded-lg bg-success-surface px-4 py-4 text-sm text-success-fg"><SuccessCheck />No visits are waiting to be finished.</p>
      ) : (
        <>
          <p data-testid="unfinished-list-total" className="mt-1 text-sm text-fg-muted">
            {unfinishedTotalLabel(result.total, mine)}. Page {result.page} of {result.pageCount}. Opening a visit does not finish, send or charge anything.
          </p>
          <ul data-testid="unfinished-list" className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {result.rows.map((r) => (
              <li key={r.appointmentId} className={cx("flex flex-wrap items-center justify-between gap-2 px-4 py-3", INTERACTIVE_ROW)}>
                <div className="min-w-0">
                  <p className="break-words font-medium">{r.clientName}</p>
                  <p className="text-xs text-fg-muted">Ended {fmt(r.endsAt, studio.timezone)}</p>
                </div>
                <div className="flex items-center gap-3">
                  <StatusPill tone="warning">Not finished</StatusPill>
                  <PendingLink href={r.href} prefetch={false} className={buttonClasses({ size: "sm" })}>{r.sessionId ? "Finish visit" : "Open visit"}</PendingLink>
                </div>
              </li>
            ))}
          </ul>
          <nav aria-label="Pages" className="mt-4 flex gap-2">
            {result.page > 1 && <PendingLink data-testid="unfinished-prev" href={href(result.page - 1)} className={buttonClasses({ size: "sm" })}>Previous</PendingLink>}
            {result.page < result.pageCount && <PendingLink data-testid="unfinished-next" href={href(result.page + 1)} className={buttonClasses({ size: "sm" })}>Next</PendingLink>}
          </nav>
        </>
      )}
    </main>
  );
}
