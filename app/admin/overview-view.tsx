import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, ArrowLink, Card, Meaning, SectionHead, StatStrip, Swatch, Tag } from "@/components/admin/kit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { BookState, canDraw, Compared, historyNote, MODE_FACT, moneyValue, NOT_CONFIRMED, noteOf, OtherCurrencies, StudioCounts, USERS_UNREAD } from "@/components/admin/book-state";
import { Ring, RunningChart, type RunningPoint } from "@/components/admin/charts";
import type { AttentionRow } from "@/lib/admin/issues";
import { addDays } from "@/lib/booking/tz";
import { amountOf, changeOf, eligibleOf, historyUnknown, movementOf, peopleOf, recurringOf, revenueOf, runningRevenue, signedTax, standingAt, studiosAt, subscriptionRows, taxOf, usersOf, type Book } from "@/lib/admin/business/definitions";
import type { SampleGap } from "@/lib/admin/business/book-reads";
import { countText, moneyText, percentText } from "@/lib/admin/business/format";
import { dayOf, endOfDay, filterQuery, longRange, monthName, shortDay, shortRange, type Filters } from "@/lib/admin/business/period";

const URGENCY = { danger: { label: "Urgent", tone: "danger" }, warning: { label: "Soon", tone: "warning" }, info: { label: "To do", tone: "info" } } as const;
const TREND_DAYS = 24;

export type OverviewProps = {
  book: Book; sampleGap: SampleGap; filters: Filters; attention: AttentionRow[]; unreadAttention: string[];
  controls: ReactNode; compare: ReactNode; loadSample: ReactNode;
};

export function OverviewView({ book, sampleGap, filters, attention, unreadAttention, controls, compare, loadSample }: OverviewProps) {
  const { period, currency } = filters;
  const query = filterQuery(filters);
  const revenue = revenueOf(book, period, currency).total.net;
  const before = revenueOf(book, period.before, currency).total.net;
  const at = standingAt(book, endOfDay(period.to));
  const recurring = recurringOf(book, at, currency);
  const eligible = eligibleOf(subscriptionRows(book, at));
  const tax = taxOf(book, period, currency);
  const studios = studiosAt(book, endOfDay(period.to));
  const users = usersOf(book, studios);
  const move = movementOf(book, period);
  const change = revenue.state === "value" && before.state === "value" ? changeOf(revenue.amount, before.amount) : null;
  const now = runningRevenue(book, period, currency);
  const then = runningRevenue(book, period.before, currency);
  const month = period.key === "mtd" || period.key === "last-month";
  const names = month ? [monthName(period.from), monthName(period.before.from)] : [shortRange(period), shortRange(period.before)];
  const trendFrom = addDays(period.to, 1 - TREND_DAYS);
  const trend = Array.from({ length: TREND_DAYS }, (_, i) => addDays(trendFrom, i));
  const joined = (peopleOf(book, studios) ?? []).map((p) => dayOf(p.joinedAt));
  const unknown = historyUnknown(book);
  return (
    <>
      <AdminHeader title="Overview" facts={[longRange(period), currency, `Compared with ${longRange(period.before, period.before.from.slice(0, 4) !== period.from.slice(0, 4))}`, ...(MODE_FACT[book.mode] ? [MODE_FACT[book.mode]] : [])]} actions={controls} />
      <BookState book={book} sampleGap={sampleGap} compare={compare} loadSample={loadSample} />
      <StatStrip stats={[
        { label: "Hone revenue", href: "/admin/revenue" + query, unit: currency, value: moneyValue(revenue, book), trend: canDraw(revenue, book) ? { values: now, color: "blue", label: "Revenue, day by day" } : undefined,
          ...noteOf(revenue, book, change === null ? "Nothing to compare with before" : `${percentText(change, true)} over last period`, change === null ? "muted" : change >= 0 ? "good" : "bad") },
        { label: "Monthly recurring", href: "/admin/subscriptions" + query, unit: currency, value: moneyValue(recurring.figure, book), trend: !canDraw(recurring.figure, book) ? undefined : { values: trend.map((day) => amountOf(recurringOf(book, standingAt(book, endOfDay(day)), currency).figure) ?? 0), color: "green", label: "Monthly recurring in the last 24 days" },
          ...noteOf(recurring.figure, book, `${countText(recurring.paying, "paying studio")} of ${eligible.length}, all currencies`, "good") },
        { label: "Net tax collected", href: "/admin/taxes" + query, unit: currency, value: moneyValue(tax.net, book), trend: !canDraw(tax.net, book) ? undefined : { values: runningRevenue(book, period, currency, (e) => (e.source === "subscription" ? signedTax(e) : 0)), color: "brown", label: "Net tax, day by day" },
          ...noteOf(tax.net, book, `${moneyValue(tax.collected, book)} collected, ${moneyValue(tax.refunded, book)} refunded`) },
        { label: "Studio users", href: "/admin/users" + query, value: users ? String(users.total) : "Unknown", trend: users ? { values: trend.map((day) => joined.filter((d) => d <= day).length), color: "blue", label: "Users by the day they joined, last 24 days" } : undefined,
          ...(users ? { note: `${users.active} active in 30 days`, tone: "good" as const } : USERS_UNREAD) },
      ]} />
      <StudioCounts withAccess={unknown ? null : eligible.length} all={studios.length} />
      <OtherCurrencies book={book} filters={filters} path="/admin" />
      <div className="mt-[1.375rem] grid gap-[1.1875rem] lg:grid-cols-[minmax(0,655fr)_minmax(0,400fr)]">
        <Card title={period.to === dayOf(book.now) ? "Revenue to date" : "Revenue"} action={<ArrowLink href={"/admin/revenue" + query}>Breakdown</ArrowLink>}>
          {canDraw(revenue, book) ? <RunningChart points={points(period.from, now, then)} name={names[0]!} beforeName={names[1]!}
            label={`Revenue adds up to ${moneyText(now.at(-1)!)} in ${shortRange(period)}, and to ${moneyText(then.at(-1)!)} in ${shortRange(period.before)}. Use the arrow keys to read each day.`} /> : <p className="py-10 text-sm text-fg-muted">{revenue.state === "failed" ? "Unknown until the money could be read." : `Unknown. ${noteOf(revenue, book, NOT_CONFIRMED).note}.`}</p>}
        </Card>
        <Card title="Subscriptions" action={<ArrowLink href={"/admin/subscriptions" + query}>Details</ArrowLink>} className="flex flex-col">
          {unknown ? <p className="py-10 text-sm text-fg-muted">Unknown. {historyNote(book)}.</p> : (
            <>
              <div className="flex flex-1 items-center gap-7 py-[1.1875rem] pl-2">
                <Ring parts={[{ key: "renew", label: "Auto-renew", value: recurring.renewing, color: "green" }, { key: "end", label: "Ending", value: recurring.ending, color: "orange" }]} total={recurring.paying} unit="paying" />
                <ul className="flex-1 text-[0.9375rem]">
                  {([["Auto-renew", recurring.renewing, "green", "renewing"], ["Ending", recurring.ending, "orange", "ending"]] as const).map(([name, n, color, show]) => (
                    <li key={name}><Link href={"/admin/subscriptions" + filterQuery(filters, { show }) + "#studios"} className={cx("-mx-2 flex min-h-[44px] items-center gap-3 rounded-md px-2 hover:bg-surface-sunken", FOCUS_RING)}><Swatch color={color} /><span className="flex-1">{name}</span><span className="admin-mono text-lg">{n}</span><span aria-hidden="true" className="text-sm font-bold text-success-fg">→</span></Link></li>
                  ))}
                </ul>
              </div>
              <div className="border-t border-line pt-2.5">
                <p className="flex items-center justify-between text-[0.9375rem] font-bold">Paid studio churn<span className="admin-mono text-[1.3125rem] font-normal leading-7">{move.churn === null ? "None yet" : percentText(move.churn)}</span></p>
                <p className="text-[0.8125rem] leading-6 text-fg-muted">{move.opening === 0 ? `No studio was paying on ${shortDay(period.from)}.` : `${move.lost.length} of the ${countText(move.opening, "studio")} paying on ${shortDay(period.from)} cancelled.`} Counted in every currency.</p>
              </div>
            </>
          )}
        </Card>
      </div>
      <section className="mt-[1.375rem]">
        <SectionHead title="Needs attention" action={<ArrowLink href="/admin/ops-alerts">Open operations</ArrowLink>} />
        {unreadAttention.length > 0 ? <p role="alert" className="border-b border-line py-3 text-sm text-danger-fg">Could not read: {unreadAttention.join(", ")}. Reload the page to try again.</p> : null}
        {attention.length === 0 ? <p className="border-b border-line py-5 text-[0.9375rem] text-fg-muted">{unreadAttention.length > 0 ? "Nothing in what could be read." : "Nothing right now."}</p> : (
          <ul>
            {attention.map((row) => (
              <li key={row.key} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 border-b border-line px-0.5 py-3 text-[0.9375rem] sm:min-h-[3.8125rem] sm:grid-cols-[6.0625rem_minmax(0,18.6875rem)_minmax(0,1fr)_auto] sm:py-2">
                <Tag tone={URGENCY[row.tone].tone}>{URGENCY[row.tone].label}</Tag>
                <span className="text-base font-bold">{row.title}</span>
                <span className="col-span-2 text-fg-muted sm:col-span-1">{row.detail}</span>
                <ArrowLink href={row.href} className="col-span-2 sm:col-span-1">{row.action}</ArrowLink>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Meaning terms={[
        ["Hone revenue", "What Hone collected from subscriptions without tax, plus Hone's own platform fees, less refunds, reversals and fees given back. What clients pay studios is never in it."],
        ["Monthly recurring", "The agreed monthly price of every paying studio at the end of the period. Free, past due and paused studios are not in it."],
        ["Paid studio churn", "Studios that were paying the night before the period and have ended by its last day, divided by all that were paying then. A planned end or a failed payment is not a loss."],
        ["Studio users", "Each person with a place in any studio, with or without a subscription, counted once. That includes suspended and archived studios. Active means signed in or used Hone in the last 30 days, in a studio that is not suspended or archived."],
        ["Days", "Whole days in Toronto. CAD and USD are never added together."],
      ]}><Compared book={book} compare={compare} /></Meaning>
    </>
  );
}

function points(from: string, now: number[], then: number[]): RunningPoint[] {
  const every = Math.max(1, Math.ceil(now.length / 5));
  return now.map((value, i) => {
    const day = addDays(from, i);
    const d = Number(day.slice(8));
    const inMonth = now.length <= 31 && now.length > 7;
    const tick = i === 0 ? shortDay(day) : inMonth ? (d % 6 === 0 && (i > 2) ? (day.slice(0, 7) === from.slice(0, 7) ? String(d) : shortDay(day)) : null) : i % every === 0 ? shortDay(day) : null;
    return { day: shortDay(day), tick, now: value, before: then[i] ?? null };
  });
}
