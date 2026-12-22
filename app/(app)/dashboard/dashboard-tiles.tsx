import { Suspense, type ReactNode } from "react";

import type { DataTone } from "@/components/ui/data-tone";
import { MetricTile, MetricTileSkeleton } from "@/components/ui/metric-tile";
import { ContentSwap } from "@/components/motion/content-swap";
import { formatWhole } from "@/lib/business-analytics/money-format";
import { formatInsightHours } from "@/lib/calendar/time-insights";
import type { ChartedWithin24hMetrics } from "@/lib/dashboard/practice-metrics";
import type { CHECK_UNAVAILABLE } from "@/lib/dashboard/needs-attention-model";
import type { BookedTile, PeriodTiles } from "@/lib/dashboard/tile-figures";
import { UNFINISHED_VIEW_ALL_HREF } from "@/lib/dashboard/unfinished-visits";

const GRID = "grid min-w-0 grid-cols-2 gap-3";
const COULD_NOT_READ = "Reload to try again.";

type Failable<T> = Promise<T | null>;

export type OwnerTilesProps = {
  mine: boolean;
  period: Failable<PeriodTiles>;
  noNextBooking: Failable<number>;
  booked: Failable<BookedTile>;
};
export type PractitionerTilesProps = {
  booked: Failable<BookedTile>;
  charting: Promise<ChartedWithin24hMetrics | typeof CHECK_UNAVAILABLE | null>;
  unfinished: Failable<number>;
};

function Slot({ tone, foot, children }: { tone: DataTone; foot: "history" | "note"; children: ReactNode }) {
  return (
    <Suspense fallback={<MetricTileSkeleton size="compact" tone={tone} foot={foot} className="h-full" />}>
      {children}
    </Suspense>
  );
}

const Arrived = ({ children }: { children: ReactNode }) => <ContentSwap reveal className="grid min-w-0">{children}</ContentSwap>;

async function CollectedTile({ period, prefix }: { period: OwnerTilesProps["period"]; prefix: string }) {
  const p = await period;
  const c = p?.collected ?? null;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-collected"
        label={`${prefix}Collected, last 30 days`}
        tone="positive"
        value={c ? formatWhole(c.value) : null}
        unavailable={COULD_NOT_READ}
        change={c ? { bp: c.changeBp } : undefined}
        history={c ? { values: c.days, label: "Collected each day, last 30 days" } : undefined}
        href={p?.collectedHref ?? "/financials/analytics"}
      />
    </Arrived>
  );
}

async function VisitsTile({ period, prefix }: { period: OwnerTilesProps["period"]; prefix: string }) {
  const p = await period;
  const v = p?.visits ?? null;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-visits"
        label={`${prefix}Completed visits, last 30 days`}
        tone="result"
        value={v ? String(v.value) : null}
        unavailable={COULD_NOT_READ}
        change={v ? { bp: v.changeBp } : undefined}
        history={v ? { values: v.days, label: "Completed visits each day, last 30 days" } : undefined}
        href={p?.visitsHref ?? "/financials/analytics?series=visits"}
      />
    </Arrived>
  );
}

async function BookedTimeTile({ booked, label }: { booked: Failable<BookedTile>; label: string }) {
  const b = await booked;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-booked"
        label={label}
        tone="result"
        value={b ? formatInsightHours(b.minutes) : null}
        unavailable={COULD_NOT_READ}
        note={b ? "From today" : undefined}
        history={b ? { values: b.days.map((d) => d.minutes), shape: "bars", label: b.days.map((d) => `${d.label}: ${formatInsightHours(d.minutes)}`).join(", ") } : undefined}
        href="/calendar"
      />
    </Arrived>
  );
}

async function NoNextBookingTile({ noNextBooking, prefix }: { noNextBooking: OwnerTilesProps["noNextBooking"]; prefix: string }) {
  const count = await noNextBooking;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-no-next-booking"
        label={`${prefix}Clients with no next booking`}
        tone={count !== null && count > 0 ? "attention" : "neutral"}
        value={count === null ? null : String(count)}
        unavailable={COULD_NOT_READ}
        note="Seen before, nothing booked"
        href="/financials/analytics#ov-nonext"
      />
    </Arrived>
  );
}

async function ChartedTile({ charting }: { charting: PractitionerTilesProps["charting"] }) {
  const read = await charting;
  const m = read !== null && typeof read === "object" ? read : null;
  const none = m !== null && m.completedCount === 0;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-charted"
        label="Charted within 24 hours"
        tone={m === null || none ? "neutral" : m.chartedWithin24hCount < m.completedCount ? "attention" : "positive"}
        value={m ? (none ? "No visits" : `${m.chartedWithin24hCount} of ${m.completedCount}`) : null}
        unavailable={COULD_NOT_READ}
        note="My visits, last 7 days"
      />
    </Arrived>
  );
}

async function UnfinishedTile({ unfinished }: { unfinished: PractitionerTilesProps["unfinished"] }) {
  const count = await unfinished;
  return (
    <Arrived>
      <MetricTile
        size="compact"
        data-testid="tile-unfinished"
        label="My unfinished visits"
        tone={count !== null && count > 0 ? "attention" : "neutral"}
        value={count === null ? null : String(count)}
        unavailable={COULD_NOT_READ}
        note={count === 0 ? "Nothing to finish" : "Open to finish"}
        href={UNFINISHED_VIEW_ALL_HREF}
      />
    </Arrived>
  );
}

export function OwnerTiles({ mine, period, noNextBooking, booked }: OwnerTilesProps) {
  const prefix = mine ? "Studio: " : "";
  return (
    <section aria-label="At a glance" data-testid="dashboard-tiles" className={`${GRID} lg:grid-cols-4`}>
      <Slot tone="positive" foot="history"><CollectedTile period={period} prefix={prefix} /></Slot>
      <Slot tone="result" foot="history"><VisitsTile period={period} prefix={prefix} /></Slot>
      <Slot tone="result" foot="history"><BookedTimeTile booked={booked} label={`${mine ? "My booked" : "Booked"} time, next 7 days`} /></Slot>
      <Slot tone="attention" foot="note"><NoNextBookingTile noNextBooking={noNextBooking} prefix={prefix} /></Slot>
    </section>
  );
}

export function PractitionerTiles({ booked, charting, unfinished }: PractitionerTilesProps) {
  return (
    <section aria-label="At a glance" data-testid="dashboard-tiles" className={`${GRID} sm:grid-cols-3 [&>*:first-child]:max-sm:col-span-2`}>
      <Slot tone="result" foot="history"><BookedTimeTile booked={booked} label="My booked time, next 7 days" /></Slot>
      <Slot tone="positive" foot="note"><ChartedTile charting={charting} /></Slot>
      <Slot tone="attention" foot="note"><UnfinishedTile unfinished={unfinished} /></Slot>
    </section>
  );
}
