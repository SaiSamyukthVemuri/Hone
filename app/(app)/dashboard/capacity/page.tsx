import Link from "next/link";
import { Suspense } from "react";

import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import type { DataTone } from "@/components/ui/data-tone";
import { SectionLabel } from "@/components/ui/section-label";
import { Tabs as AnalyticsTabs } from "@/app/(app)/financials/analytics/analytics-tabs";
import {
  getOwnerCapacityBriefing,
  type OwnerCapacityBriefing,
} from "@/lib/dashboard/owner-capacity";
import type { Fact } from "@/lib/dashboard/owner-capacity-model";
import { isFollowUpView, parseFollowUpParams, type FollowUpParams } from "@/lib/retention/follow-up-page";
import { loadFollowUps } from "@/lib/retention/follow-up-read";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import type { Practitioner, Studio } from "@/lib/types/database";

import { CapacityViews, FollowUpHeader, FollowUpScreen, FollowUpSkeleton } from "./follow-up-screen";

export const metadata = { title: "Practice capacity" };

export default async function PracticeCapacityPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <section className="rounded-xl border border-line bg-surface-sunken p-6 text-sm text-fg-muted">
        Only studio owners can see practice capacity.
      </section>
    );
  }

  const raw = (await searchParams) ?? {};
  if (isFollowUpView(raw)) {
    const params = parseFollowUpParams(raw);
    return (
      <div className="space-y-6">
        <AnalyticsTabs current="Capacity" />
        <CapacityViews current="follow-up" />
        <FollowUpHeader />
        <Suspense fallback={<FollowUpSkeleton />}>
          <FollowUps practitioner={practitioner} studio={studio} params={params} />
        </Suspense>
      </div>
    );
  }

  const briefing = await getOwnerCapacityBriefing(studio);
  return (
    <div className="space-y-6">
      <AnalyticsTabs current="Capacity" />
      <CapacityViews current="capacity" />
      <CapacityBriefing briefing={briefing} />
    </div>
  );
}

async function FollowUps({ practitioner, studio, params }: { practitioner: Practitioner; studio: Studio; params: FollowUpParams }) {
  return <FollowUpScreen read={await loadFollowUps(practitioner, studio, new Date())} params={params} />;
}

function Figure({
  fact,
  format = (n: number) => n.toLocaleString(),
  suffix,
}: {
  fact: Fact<number>;
  format?: (value: number) => string;
  suffix?: string;
}) {
  if (!fact.known) return <NotKnown reason={fact.reason} />;
  return (
    <p className="text-2xl font-semibold tabular-nums tracking-tight">
      {format(fact.value)}
      {suffix ? <span className="ml-1 text-base font-normal text-fg-muted">{suffix}</span> : null}
    </p>
  );
}

function NotKnown({ reason }: { reason: string }) {
  return (
    <>
      <p className="text-sm font-medium text-fg-muted">Not enough evidence yet</p>
      <p className="mt-1 text-xs text-fg-muted">{reason}</p>
    </>
  );
}

function Card({
  label,
  children,
  note,
  tone,
}: {
  label: string;
  children: React.ReactNode;
  note?: string;
  tone: DataTone;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <h3 className="flex items-center gap-2 text-xs text-fg-muted">
        <DataDot tone={tone} />
        {label}
      </h3>
      <div className="mt-2">{children}</div>
      {note ? <p className="mt-2 text-xs text-fg-muted">{note}</p> : null}
    </div>
  );
}

function CapacityBriefing({ briefing }: { briefing: OwnerCapacityBriefing }) {
  const { clients, depth, futureTreatmentMinutes, rebookingWorklist } = briefing;
  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Practice capacity</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Who is in treatment, and who has no treatment booked. Times are{" "}
          {briefing.timezone}.
        </p>
      </header>

      <section>
        <SectionLabel as="h2">Clients</SectionLabel>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Card
            label="Client records"
            tone="neutral"
            note="Every client on file who is not archived. Not a measure of who is in treatment."
          >
            <Figure fact={clients.totalRecords} />
          </Card>
          <Card label="Active treatment clients" tone="result" note={`${clients.activeTreatmentBasis} Paused clients are not counted.`}>
            <Figure fact={clients.activeTreatment} />
          </Card>
          <Card
            label="No future treatment booked"
            tone={needsBooking(clients.activeTreatmentWithoutFutureBooking)}
            note="Active treatment clients with no upcoming treatment appointment. A booked consultation does not count as treatment."
          >
            <Figure fact={clients.activeTreatmentWithoutFutureBooking} />
          </Card>
        </div>

        {rebookingWorklist.known && rebookingWorklist.value.length > 0 && (
          <div className="mt-3 rounded-xl border border-line bg-surface p-4">
            <h3 className="text-sm font-semibold">Who to rebook</h3>
            <ul className="mt-1 grid gap-x-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {rebookingWorklist.value.map((c) => (
                <li key={c.clientId}>
                  <Link
                    href={`/clients/${c.clientId}`}
                    prefetch={false}
                    className={cx("-mx-2 flex min-h-11 items-center rounded-md px-2 [overflow-wrap:anywhere]", INTERACTIVE_ROW)}
                  >
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section>
        <SectionLabel as="h2">Future treatment booking depth</SectionLabel>
        <p className="mt-1 text-xs text-fg-muted">
          Counted cumulatively across future treatment appointments only. A client
          with three booked treatments appears in all three bands. Consultations do
          not count.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Card label="No treatment booked" tone={needsBooking(factOf(depth, (d) => d.zero))}>
            <Figure fact={factOf(depth, (d) => d.zero)} />
          </Card>
          <Card label="1 or more treatments" tone="result">
            <Figure fact={factOf(depth, (d) => d.oneOrMore)} />
          </Card>
          <Card label="2 or more treatments" tone="result">
            <Figure fact={factOf(depth, (d) => d.twoOrMore)} />
          </Card>
          <Card label="3 or more treatments" tone="result">
            <Figure fact={factOf(depth, (d) => d.threeOrMore)} />
          </Card>
        </div>
      </section>

      <section>
        <SectionLabel as="h2">Current clients’ upcoming treatment time</SectionLabel>
        <div className="mt-3">
          <Card
            label="Treatment time booked"
            tone="result"
            note="Current, non-archived clients only. Treatment appointments only; consultations and buffers are excluded."
          >
            <Figure
              fact={futureTreatmentMinutes}
              format={(m) => (m / 60).toFixed(1)}
              suffix="hours"
            />
          </Card>
        </div>
      </section>

      <p className="text-xs text-fg-muted">
        Read-only. This page answers who is in treatment and who has no treatment
        booked. A booked consultation is not treatment. It does not yet report how
        soon a new client could be seen, weekly capacity, or new-client demand.
      </p>
    </div>
  );
}

function needsBooking(fact: Fact<number>): DataTone {
  return fact.known && fact.value > 0 ? "attention" : "neutral";
}

function factOf<T, U>(fact: Fact<T>, pick: (value: T) => U): Fact<U> {
  return fact.known ? { known: true, value: pick(fact.value) } : fact;
}
