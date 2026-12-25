import { Suspense } from "react";

import { SectionLabel } from "@/components/ui/section-label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { currencyLabel, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { AHEAD_WEEKS, aheadDays, type AheadWeek, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { practitionerHoursOn } from "@/lib/booking/practitioner-hours";
import { formatTimeForStudio, localDateString, resolveTimeFormat } from "@/lib/booking/tz";
import { formatInsightHours } from "@/lib/calendar/time-insights";
import { loadOpenTime, type OpenTime } from "@/lib/dashboard/open-time";
import { formatExact } from "@/lib/business-analytics/money-format";
import { loadBookedAhead, loadWeekSoFar } from "@/lib/finance/booked-ahead";
import type { Studio } from "@/lib/types/database";
import type { AheadPrice } from "@/lib/finance/booked-ahead-model";
import { UNKNOWN_EXPLANATION } from "@/lib/finance/financial-copy";

import { AheadDays } from "./ahead-days";

type AheadStudio = Pick<Studio, "id" | "timezone" | "buffer_minutes" | "practitioner_capacity_enabled" | "practitioner_capacity_booking_enabled" | "practitioner_hours_enabled"> & { time_format_preference?: string | null };
type Viewer = { id: string; role: string };
const day = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));
const range = (days: readonly string[]) => [...new Set([days[0]!, days.at(-1)!])].map((d) => day(d, { weekday: "short", month: "short", day: "numeric", year: "numeric" })).join(" to ");
const appointments = (n: number) => (n === 1 ? "1 appointment" : `${n} appointments`);
const withoutPrice = (n: number) => (n === 0 ? "" : `${n} without a price`);
const NO_PRICE: Record<Extract<AheadPrice, { known: false }>["why"], string> = { none: "No price", unclear: "Price needs checking" };

const moneyIn = (currency: PaymentCurrency | null) => (cents: number) => formatExact(cents) + (currency ? " " + currencyLabel(currency) : "");

function Heading({ week, period, days }: { week: AheadWeek; period: ReportingPeriod; days?: readonly string[] }) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <SectionLabel as="h2">Projected service revenue</SectionLabel>
        <SegmentedControl kind="links" label="Week" current={week} currentIs="true" items={(Object.keys(AHEAD_WEEKS) as AheadWeek[]).map((key) => ({ key, label: AHEAD_WEEKS[key], scroll: false, href: `/financials?ahead=${key}${period === "today" ? "" : `&period=${period}`}` }))} />
      </div>
      {days && <p className="text-sm text-fg">{range(days)}</p>}
    </>
  );
}

export const BookedAheadPending = ({ week, period }: { week: AheadWeek; period: ReportingPeriod }) => (
  <section className="flex flex-col gap-3">
    <Heading week={week} period={period} />
    <p role="status" className="text-sm text-fg-muted">Loading booked appointments…</p>
  </section>
);

// Constraint: hours that cannot be read or added up (own hours, one calendar) never hold back the amount.
const openHours = async (viewer: Viewer, studio: AheadStudio, week: AheadWeek, now: Date) =>
  practitionerHoursOn(studio) && studio.practitioner_capacity_enabled !== true ? null : loadOpenTime(viewer, studio, "everyone", now, aheadDays(localDateString(now, studio.timezone), week)).catch(() => null);

export async function BookedAhead({ studio, viewer, week, period }: { studio: AheadStudio; viewer: Viewer; week: AheadWeek; period: ReportingPeriod }) {
  if (viewer.role !== "owner") return null;
  const now = new Date();
  const [load, open] = await Promise.all([loadBookedAhead(studio, week, { viewerIsOwner: true }, now), openHours(viewer, studio, week, now)]);
  if (!load.ok) {
    return (
      <section data-testid="booked-ahead" className="flex flex-col gap-3">
        <Heading week={week} period={period} days={load.days} />
        <p className="text-sm text-fg">{UNKNOWN_EXPLANATION.unavailable}</p>
      </section>
    );
  }
  const { ahead, currency, practitioners } = load;
  const money = moneyIn(currency);
  const clock = resolveTimeFormat(studio);
  const closed = new Set(open?.known ? open.days.flatMap((d) => (d.works ? [] : [d.date])) : []);
  return (
    <section data-testid="booked-ahead" className="flex flex-col gap-4">
      <Heading week={week} period={period} days={ahead.days.map((d) => d.date)} />
      <div className="flex flex-col gap-1">
        <p className="text-4xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">{ahead.cents === null ? "No price" : money(ahead.cents)}</p>
        <p className="text-sm text-fg">{ahead.visits === 0 ? "No appointments booked" : appointments(ahead.visits) + " booked"}</p>
        {ahead.visits > 0 && <p className="text-sm text-fg-muted">Uses clients&apos; own prices</p>}
        {ahead.withoutPrice > 0 && <p className="text-sm text-fg-muted">{withoutPrice(ahead.withoutPrice)}, not in the amount</p>}
        {currency === null && <p className="text-sm text-fg-muted">Payment currency not set</p>}
      </div>
      <Hours booked={ahead.minutes} open={open} />
      <AheadDays
        week={week}
        days={ahead.days.map((d) => ({
          date: d.date,
          label: day(d.date, { weekday: "short", month: "short", day: "numeric" }),
          count: d.visits === 0 ? (closed.has(d.date) ? "Closed" : "No bookings") : [appointments(d.visits), withoutPrice(d.withoutPrice)].filter(Boolean).join(", "),
          amount: d.visits === 0 ? null : d.cents === null ? "No price" : money(d.cents),
          visits: d.list.map((v) => ({
            id: v.id,
            time: formatTimeForStudio(new Date(v.startsAt), studio.timezone, clock),
            client: v.clientName,
            detail: [v.serviceName ?? "No service", v.minutes !== null && formatInsightHours(v.minutes), v.practitionerId && practitioners.get(v.practitionerId)].filter(Boolean).join(", "),
            amount: v.price.known ? money(v.price.cents) : NO_PRICE[v.price.why],
          })),
        }))}
      />
      <Suspense fallback={<p role="status" className="text-sm text-fg-muted">Loading this week so far…</p>}>
        <ThisWeekSoFar studio={studio} currency={currency} />
      </Suspense>
    </section>
  );
}

function Hours({ booked, open }: { booked: number | null; open: OpenTime | null }) {
  if (booked === null || !open?.known) return <p className="text-sm text-fg-muted">Hours not available</p>;
  const all = booked + open.minutes;
  if (all === 0) return <p className="text-sm text-fg-muted">{open.worksThisWeek ? "No time left to book" : "Closed"}</p>;
  const share = Math.round((booked / all) * 100);
  return (
    <div data-testid="booked-hours" className="flex max-w-md flex-col gap-2">
      <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-neutral-100">
        <div className="h-full bg-accent" style={{ width: share + "%" }} />
      </div>
      <p className="flex flex-wrap justify-between gap-x-4 text-sm tabular-nums">
        <span>{formatInsightHours(booked)} booked</span>
        <span>{formatInsightHours(open.minutes)} open</span>
        <span className="font-medium">{share}% booked</span>
      </p>
    </div>
  );
}

export async function ThisWeekSoFar({ studio, currency }: { studio: Pick<AheadStudio, "id" | "timezone">; currency: PaymentCurrency | null }) {
  const soFar = await loadWeekSoFar(studio, currency, { viewerIsOwner: true });
  const money = moneyIn(currency);
  return (
    <div className="flex flex-col">
      <SectionLabel as="h3">This week so far</SectionLabel>
      <SoFar label="Completed" value={soFar.completed && (soFar.completed.cents === null ? "No price" : money(soFar.completed.cents))}
        note={soFar.completed && soFar.completed.withoutPrice > 0 && withoutPrice(soFar.completed.withoutPrice) + ", not in the amount"} />
      <SoFar label="Collected for this week's visits" value={soFar.collected && money(soFar.collected.cents)}
        note={soFar.collected && soFar.collected.toCheck > 0 && (soFar.collected.toCheck === 1 ? "1 payment to check, not in the amount" : `${soFar.collected.toCheck} payments to check, not in the amount`)} />
    </div>
  );
}

function SoFar({ label, value, note }: { label: string; value: string | null; note: string | null | false }) {
  return (
    <div className="border-t border-line py-3 first-of-type:border-t-0">
      <div className="flex items-baseline justify-between gap-4 text-sm">
        <span>{label}</span>
        <span className="tabular-nums font-medium">{value ?? "Not available"}</span>
      </div>
      {note && <p className="text-sm text-fg-muted">{note}</p>}
    </div>
  );
}
