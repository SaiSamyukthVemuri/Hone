import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { INTERACTIVE_ROW, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { SuccessCheck } from "@/components/ui/success-check";
import { loadClientsWithNoNextBooking, NO_NEXT_BOOKING_HREF, NO_NEXT_BOOKING_PAGE_SIZE } from "@/lib/dashboard/no-next-visit";
import { practitionerFilterForScope, resolveRosterScope, rosterScopeParam, type RosterScope } from "@/lib/dashboard/roster-scope";
import { parseUnfinishedPage } from "@/lib/dashboard/unfinished-visits";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { hasMultipleActivePractitioners } from "../has-multiple-active-practitioners";
import { RosterScopeToggle } from "../roster-scope-toggle";

export const dynamic = "force-dynamic";

export default async function NoNextBookingPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[]; who?: string | string[] }>;
}) {
  const { studio, practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-6">
        <h1 className="text-2xl font-semibold tracking-tight">No next booking</h1>
        <p data-testid="no-next-booking-owner-only" className="mt-4 text-sm text-fg-muted">Only a studio owner can see this list.</p>
      </main>
    );
  }
  const sp = await searchParams;
  const scope = resolveRosterScope(sp.who, { isOwner: true });
  const who = rosterScopeParam(scope, { isOwner: true });
  const mine = scope === "mine";
  const [rows, team] = await Promise.all([
    loadClientsWithNoNextBooking(practitioner, studio.id, new Date().toISOString(), practitionerFilterForScope(scope, practitioner.id)).catch(() => null),
    hasMultipleActivePractitioners(studio.id).catch(() => false),
  ]);
  const pageCount = Math.max(1, Math.ceil((rows?.length ?? 0) / NO_NEXT_BOOKING_PAGE_SIZE));
  const page = Math.min(parseUnfinishedPage(sp.page), pageCount);
  const shown = rows?.slice((page - 1) * NO_NEXT_BOOKING_PAGE_SIZE, page * NO_NEXT_BOOKING_PAGE_SIZE) ?? [];
  const query = (p: number, w: string | null) => {
    const params = new URLSearchParams();
    if (p > 1) params.set("page", String(p));
    if (w) params.set("who", w);
    const q = params.toString();
    return q ? `${NO_NEXT_BOOKING_HREF}?${q}` : NO_NEXT_BOOKING_HREF;
  };
  const scopeHref = (s: RosterScope) => query(1, rosterScopeParam(s, { isOwner: true }));
  const lastVisit = new Intl.DateTimeFormat("en-CA", { timeZone: studio.timezone, dateStyle: "medium" });
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6">
      <p className="text-sm"><Link href={who ? `/dashboard?who=${who}` : "/dashboard"} className={cx("inline-flex min-h-11 items-center text-fg-muted pointer-fine:min-h-8", TEXT_LINK_FEEDBACK)}>Back to dashboard</Link></p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{mine ? "My clients with no next booking" : "Clients with no next booking"}</h1>
        {team && <RosterScopeToggle scope={scope} mineHref={scopeHref("mine")} everyoneHref={scopeHref("everyone")} />}
      </div>
      {rows === null ? (
        <p role="alert" data-testid="no-next-booking-unavailable" className="mt-4 rounded-lg bg-danger-surface px-4 py-3 text-sm text-danger-fg">Could not load the list. Nothing was changed. Reload to try again.</p>
      ) : rows.length === 0 ? (
        <p data-testid="no-next-booking-empty" className="mt-4 flex items-center gap-3 rounded-lg bg-success-surface px-4 py-4 text-sm text-success-fg"><SuccessCheck />Everyone seen before has a next visit booked.</p>
      ) : (
        <>
          <p data-testid="no-next-booking-total" className="mt-1 text-sm text-fg-muted">
            {rows.length} {rows.length === 1 ? "client" : "clients"} seen before with nothing booked. Most recent visit first. Page {page} of {pageCount}.
          </p>
          <ul data-testid="no-next-booking-list" className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {shown.map((c) => (
              <li key={c.clientId} className={cx("flex flex-wrap items-center justify-between gap-2 px-4 py-3", INTERACTIVE_ROW)}>
                <div className="min-w-0">
                  <p className="break-words font-medium">{c.name}</p>
                  <p className="text-xs text-fg-muted">Last visit {lastVisit.format(new Date(c.lastVisit))}</p>
                </div>
                <PendingLink href={`/clients/${c.clientId}`} prefetch={false} className={buttonClasses({ size: "sm" })}>Open client</PendingLink>
              </li>
            ))}
          </ul>
          {pageCount > 1 && (
            <nav aria-label="Pages" className="mt-4 flex gap-2">
              {page > 1 && <PendingLink href={query(page - 1, who)} className={buttonClasses({ size: "sm" })}>Previous</PendingLink>}
              {page < pageCount && <PendingLink href={query(page + 1, who)} className={buttonClasses({ size: "sm" })}>Next</PendingLink>}
            </nav>
          )}
        </>
      )}
    </main>
  );
}
