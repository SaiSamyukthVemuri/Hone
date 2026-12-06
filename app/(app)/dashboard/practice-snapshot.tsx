import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { dashboardDayHref } from "@/lib/dashboard/day-navigation";
import type { PracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";
import type { ReportingPeriod } from "@/lib/booking/reporting-period";

// PR #208: Practice Dashboard V1 snapshot. Plain, iPad-friendly cards:
// appointment counts, booked/completed SERVICE VALUE (service-menu
// prices; NEVER labeled revenue: collected totals are not a
// dashboard metric), a
// payments status card that keeps the test-mode posture explicit, and
// Hone-specific action cards linking into Record Keeping.

const PERIODS: Array<{ key: ReportingPeriod; label: string }> = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
];

function formatCad(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-neutral-50 p-4 dark:bg-neutral-900/50">
      <h3 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-sm">
      <span className="text-neutral-600 dark:text-neutral-400">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
}

export function PracticeSnapshot({
  metrics,
  livemode = false,
  selectedDay,
  todayLocal,
  who = null,
  staffManaged = false,
  children,
}: {
  metrics: PracticeDashboardMetrics;
  // PR #323: deployment mode. Gates the factual "Live payments On/Off" +
  // "Test payments" labels in the Payments card. Defaults false (test).
  livemode?: boolean;
  /** Studio-local selected day, so period links preserve it. */
  selectedDay: string;
  todayLocal: string;
  /** HON-48 B1: the Mine / Everyone choice, kept on the period links. */
  who?: string | null;
  /** HON-65: both HON-47 client self-service settings are off. Hides "Late cancellations" (nothing sets that reason on a staff cancel). */
  staffManaged?: boolean;
  /** The owner's last row inside the card (the capacity link). */
  children?: React.ReactNode;
}) {
  const a = metrics.appointments;
  // HON-44: null for a non-owner. The loader never read the prices or payment
  // attempts, so there is nothing here to hide; the cards are simply absent.
  const money = metrics.money;
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
      {/* This section carries its own h2. Without one, its cards' h3s would
          nest under the PRECEDING h2 in the accessibility tree: "Birthdays
          this month", so a screen-reader user navigating by heading would
          find "Service value" and "Payments" as children of Birthdays. The
          attention surface this file used to host is gone entirely: Dashboard
          V2 Part 2B folded it into the one normalized To-do model
          (lib/dashboard/todo-model.ts). This file is REPORTING only. */}
      {/* Integrated card header: the title on the left, the Today / Week / Month segmented control
          top-right. Same PendingLink contract as before (server-driven, scroll={false}, aria-current). */}
      <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-medium">Practice snapshot</h2>
      <div
        role="group"
        aria-label="Reporting period"
        className="inline-flex rounded-lg border border-neutral-300 p-0.5 dark:border-neutral-700"
      >
        {PERIODS.map((p) => (
          <PendingLink
            key={p.key}
            /* Carries the selected day through. Hardcoding `/dashboard?period=…`
               would snap the appointment briefing back to today every time a
               period pill was clicked — silently, because the day simply
               vanishes rather than erroring. The two controls must not fight. */
            href={dashboardDayHref({ day: selectedDay, todayLocal, period: p.key, who })}
            /* The snapshot is the LAST section on the Dashboard, so a
               practitioner re-cutting these numbers is always scrolled down.
               Next's App Router applies a forward-navigation scroll to every
               <Link> by default: it takes the segment's DOM node, sees its top
               edge is above the viewport and sets
               `documentElement.scrollTop = 0`. The period changed correctly and
               the reader was thrown to the top of the page, away from the very
               numbers they had just asked for. This stays server-driven
               query navigation — only the scroll reset is declined. */
            scroll={false}
            pendingLabel="Loading period…"
            aria-current={metrics.period === p.key ? "page" : undefined}
            className={
              metrics.period === p.key
                ? "inline-flex min-h-[40px] items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
                : "inline-flex min-h-[40px] items-center rounded-md px-4 text-sm text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            }
          >
            {p.label}
          </PendingLink>
        ))}
      </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card title={`Appointments ${metrics.periodLabel}`}>
          <p className="text-3xl font-semibold tabular-nums">{a.total}</p>
          <p className="text-xs text-neutral-500">
            {a.total === 1 ? "appointment" : "appointments"}{" "}
            {metrics.periodLabel}
          </p>
          <Stat label="Completed" value={a.completed} />
          <Stat label="Upcoming" value={a.upcoming} />
          <Stat label="Cancelled" value={a.cancelled} />
          <Stat label="No-shows" value={a.noShows} />
          {!staffManaged && (
            <Stat label="Late cancellations" value={a.lateCancellations} />
          )}
        </Card>

        {money && (
          <Card title="Service value">
            <Stat
              label="Booked service value"
              value={formatCad(money.bookedValueCents)}
            />
            <Stat
              label="Completed service value"
              value={formatCad(money.completedValueCents)}
            />
            {/* REQUIRED posture copy for the test-mode branch. */}
            <p className="text-[11px] text-neutral-500">
              Values are based on booked service prices, not collected live
              payments.
            </p>
          </Card>
        )}

        {money && (
          <Card title="Payments">
            {/* Mode-aware card (the promised #323 copy fast-follow, done after
                live billing was proven). The counts come from the CURRENT
                deployment mode only (practice-metrics is scoped by
                inferStripeLivemode()), so the labels flip with the mode,
                live counts are never rendered under test-mode copy. The
                test-only status lines below are hidden in live. */}
            <Stat label="Live payments" value={livemode ? "On" : "Off"} />
            {!livemode && <Stat label="Test payments" value="Available" />}
            {!livemode && (
              <Stat label="Collected revenue" value="Not enabled yet" />
            )}
            <div className="mt-1 border-t border-neutral-200 pt-2 dark:border-neutral-800">
              <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
                {livemode ? "Live payments" : "Test mode only"} (
                {metrics.periodLabel})
              </p>
              {/* DASH-TRUTH-03: the prepared-payments row is removed. Preparing
                  a payment is internal plumbing on the way to charging one: it
                  is not an outcome a practitioner runs their practice on, and it
                  invited reading a prepared-but-uncharged payment as money taken.
                  The outcome-oriented rows below stay. The underlying
                  `testPayments.prepared` metric is deliberately left computed:
                  it is a truthful count with a plausible operational use, and
                  this tranche is about what the Dashboard SHOWS. */}
              <Stat
                label={livemode ? "Payments charged" : "Test payments charged"}
                value={money.testPayments.charged}
              />
              <Stat
                label={livemode ? "Refunds" : "Test refunds"}
                value={money.testPayments.refunds}
              />
            </div>
            {!livemode && (
              <p className="text-[11px] text-neutral-500">
                Collected revenue will appear after live payments are enabled.
              </p>
            )}
          </Card>
        )}
      </div>
      {children}
    </section>
  );
}

// FIDELITY F: this card moved out of the snapshot's grid into the dashboard's lower row (beside the
// booking card). Same content and wording, same studio-level-only rule.
// PR #225: treatment-memory loop health. Studio-level only; never grouped or ranked by practitioner.
export function ChartedWithin24hCard({ metrics }: { metrics: PracticeDashboardMetrics }) {
  return (
        <Card title="Charted within 24h">
          {metrics.chartedWithin24h.completedCount === 0 ? (
            <>
              <p className="text-sm text-neutral-500">
                No recent completed sessions yet.
              </p>
              <p className="text-[11px] text-neutral-500">
                Once appointments are completed, this shows how many were
                charted within 24 hours (last 7 days).
              </p>
            </>
          ) : (
            <>
              <p className="text-3xl font-semibold tabular-nums">
                {metrics.chartedWithin24h.chartedWithin24hCount}/
                {metrics.chartedWithin24h.completedCount}
              </p>
              <p className="text-xs text-neutral-500">
                Recently completed sessions with charting saved within 24
                hours (last 7 days).
              </p>
            </>
          )}
          <p className="text-[11px] text-neutral-500">
            Keeps Before Today and Treatment Intelligence current.
          </p>
        </Card>
  );
}
