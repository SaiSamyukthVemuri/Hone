import Link from "next/link";

import { SectionLabel } from "@/components/ui/section-label";
import { Tabs as AnalyticsTabs } from "@/app/(app)/financials/analytics/analytics-tabs";
import {
  getOwnerCapacityBriefing,
  type OwnerCapacityBriefing,
} from "@/lib/dashboard/owner-capacity";
import type { Fact } from "@/lib/dashboard/owner-capacity-model";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export const metadata = { title: "Practice capacity" };

export default async function PracticeCapacityPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg-muted">
        Only studio owners can see practice capacity.
      </section>
    );
  }

  const briefing = await getOwnerCapacityBriefing(studio);
  return (
    <div className="space-y-6">
      <AnalyticsTabs current="Capacity" />
      <CapacityBriefing briefing={briefing} />
    </div>
  );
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
    <p className="text-3xl font-semibold tabular-nums">
      {format(fact.value)}
      {suffix ? <span className="ml-1 text-base font-normal text-fg-muted">{suffix}</span> : null}
    </p>
  );
}

function NotKnown({ reason }: { reason: string }) {
  return (
    <>
      <p className="text-base font-medium text-fg-muted">Not enough evidence yet</p>
      <p className="mt-1 text-xs text-fg-muted">{reason}</p>
    </>
  );
}

function Card({
  label,
  children,
  note,
}: {
  label: string;
  children: React.ReactNode;
  note?: string;
}) {
  return (
    <div className="rounded-lg border border-line p-4">
      <SectionLabel size="caption" as="h3">
        {label}
      </SectionLabel>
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
        <h1 className="text-xl font-semibold">Practice capacity</h1>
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
            note="Every client on file who is not archived. Not a measure of who is in treatment."
          >
            <Figure fact={clients.totalRecords} />
          </Card>
          <Card label="Active treatment clients" note={`${clients.activeTreatmentBasis} Paused clients are not counted.`}>
            <Figure fact={clients.activeTreatment} />
          </Card>
          <Card
            label="No future treatment booked"
            note="Active treatment clients with no upcoming treatment appointment. A booked consultation does not count as treatment."
          >
            <Figure fact={clients.activeTreatmentWithoutFutureBooking} />
          </Card>
        </div>

        {rebookingWorklist.known && rebookingWorklist.value.length > 0 && (
          <div className="mt-4 rounded-lg border border-line p-4">
            <SectionLabel size="caption" as="h3">
              Who to rebook
            </SectionLabel>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-sm">
              {rebookingWorklist.value.map((c) => (
                <li key={c.clientId}>
                  <Link
                    href={`/clients/${c.clientId}`}
                    className="underline underline-offset-4 hover:text-fg"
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
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <Card label="No treatment booked">
            <Figure fact={factOf(depth, (d) => d.zero)} />
          </Card>
          <Card label="1 or more treatments">
            <Figure fact={factOf(depth, (d) => d.oneOrMore)} />
          </Card>
          <Card label="2 or more treatments">
            <Figure fact={factOf(depth, (d) => d.twoOrMore)} />
          </Card>
          <Card label="3 or more treatments">
            <Figure fact={factOf(depth, (d) => d.threeOrMore)} />
          </Card>
        </div>
      </section>

      <section>
        <SectionLabel as="h2">Current clients’ upcoming treatment time</SectionLabel>
        <div className="mt-3">
          <Card
            label="Treatment time booked"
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

function factOf<T, U>(fact: Fact<T>, pick: (value: T) => U): Fact<U> {
  return fact.known ? { known: true, value: pick(fact.value) } : fact;
}
