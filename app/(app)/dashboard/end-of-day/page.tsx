import { Suspense } from "react";

import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { PageHeader } from "@/components/ui/page-header";
import { resolveTimeFormat, todayInTz } from "@/lib/booking/tz";
import { endOfDayHref, nextCloseoutDay, resolveCloseoutDay } from "@/lib/closeout/end-of-day-model";
import { loadEndOfDay, type EndOfDayRequest } from "@/lib/closeout/end-of-day-read";
import { canNavigatePrevious, dayHeading, daySubLabel, previousDay } from "@/lib/dashboard/day-navigation";
import { practitionerFilterForScope, resolveRosterScope, rosterScopeParam, type RosterScope } from "@/lib/dashboard/roster-scope";
import { UNFINISHED_VIEW_ALL_HREF } from "@/lib/dashboard/unfinished-visits";
import { getPractitionersForStudio, requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { RosterScopeToggle } from "../roster-scope-toggle";
import { EndOfDayScreen, EndOfDaySkeleton, EndOfDayUnavailable, type EndOfDayScreenProps } from "./end-of-day-screen";

export const dynamic = "force-dynamic";
export const metadata = { title: "End of day" };

async function Day({ request, ...screen }: { request: EndOfDayRequest } & Omit<EndOfDayScreenProps, "view">) {
  const view = await loadEndOfDay(request).catch(() => null);
  return view ? <EndOfDayScreen view={view} {...screen} /> : <EndOfDayUnavailable retryHref={screen.retryHref} />;
}

export default async function EndOfDayPage({ searchParams }: { searchParams: Promise<{ day?: string | string[]; who?: string | string[] }> }) {
  const { studio, practitioner } = await requirePractitionerWithStudio();
  const isOwner = practitioner.role === "owner";
  const sp = await searchParams;
  const todayLocal = todayInTz(studio.timezone);
  const day = resolveCloseoutDay(sp.day, todayLocal);
  const scope = resolveRosterScope(sp.who, { isOwner });
  const who = rosterScopeParam(scope, { isOwner });
  const team = await getPractitionersForStudio(studio.id).then((rows) => rows.length > 1).catch(() => false);

  const href = (d: string, w = who) => endOfDayHref({ day: d, todayLocal, who: w });
  const scopeHref = (s: RosterScope) => href(day, rosterScopeParam(s, { isOwner }));
  const withWho = (path: string) => (who ? `${path}?who=${who}` : path);
  const next = nextCloseoutDay(day, todayLocal);
  const sub = daySubLabel(day, todayLocal);
  const step = buttonClasses({ size: "sm" });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-3">
        <PendingLink href={withWho("/dashboard")} className={cx("inline-flex min-h-[44px] w-fit items-center text-sm text-fg-muted pointer-fine:min-h-6", TEXT_LINK_FEEDBACK)}>Back to dashboard</PendingLink>
        <PageHeader
          title="End of day"
          description="What is left from each visit, and where to finish it."
          action={team ? <RosterScopeToggle scope={scope} mineHref={scopeHref("mine")} everyoneHref={scopeHref("everyone")} /> : undefined}
        />
      </div>
      <nav aria-label="Day" className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-base font-semibold">
          {dayHeading(day, todayLocal)}
          {sub ? <span className="ml-2 text-sm font-normal text-fg-muted">{sub}</span> : null}
        </p>
        <span className="flex gap-2">
          {canNavigatePrevious(day, todayLocal) ? <PendingLink href={href(previousDay(day))} prefetch={false} className={step}>Previous day</PendingLink> : null}
          {next ? <PendingLink href={href(next)} prefetch={false} className={step}>Next day</PendingLink> : null}
        </span>
      </nav>
      <Suspense key={`${day}:${scope}`} fallback={<EndOfDaySkeleton />}>
        <Day
          request={{
            studio,
            viewer: { practitionerId: practitioner.id, isOwner },
            practitionerFilter: practitionerFilterForScope(scope, practitioner.id),
            day,
            todayLocal,
            nowIso: new Date().toISOString(),
          }}
          timezone={studio.timezone}
          timeFormat={resolveTimeFormat(studio)}
          isOwner={isOwner}
          showPractitioner={team && scope === "everyone"}
          isToday={day === todayLocal}
          retryHref={href(day)}
          olderHref={withWho(UNFINISHED_VIEW_ALL_HREF)}
        />
      </Suspense>
    </div>
  );
}
