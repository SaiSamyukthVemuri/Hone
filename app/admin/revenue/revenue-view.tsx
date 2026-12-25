import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, actionClass, ArrowLink, Meaning, NUM, Pager, SearchBox, SectionHead, StatStrip, TABLE, TD, TH } from "@/components/admin/kit";
import { BookState, canDraw, Compared, historyNote, MODE_FACT, moneyValue, NOT_CONFIRMED, noteOf } from "@/components/admin/book-state";
import { SourceBreakdown, type SourceBar } from "@/components/admin/charts";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { addDays } from "@/lib/booking/tz";
import { amountOf, changeOf, costsOf, historyUnknown, notCompared, recurringOf, revenueOf, signedNet, signedTax, standingAt, type Book, type Figure } from "@/lib/admin/business/definitions";
import type { CardVolume } from "@/lib/admin/business/card-volume";
import { countText, moneyText } from "@/lib/admin/business/format";
import { bucketsOf, dayOf, daysIn, endOfDay, filterQuery, longRange, shortDay, shortRange, startOfDay, VIEWS, type Filters, type View } from "@/lib/admin/business/period";
import { findTransactions, kindName, PAGE_ROWS, revenueByStudio, SOURCES, WAYS, type Transaction, type TransactionQuery } from "@/lib/admin/business/transactions";
import { stripePage } from "@/lib/admin/stripe-page";

const SUM_WIDTHS = ["sm:w-[20.9%]", "sm:w-[26.1%]", "sm:w-[23.8%]"];
const WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const VIEW_NAME: Record<View, string> = { period: "Period", days: "Days", months: "Months", years: "Years" };

function barsOf(book: Book, { period, currency }: Filters, view: View): SourceBar[] {
  const buckets = bucketsOf(period, view);
  return buckets.map((bucket, i): SourceBar => {
    const days = daysIn(bucket);
    const last = buckets[i - 1];
    const cut = last && daysIn(last) > days ? { from: last.from, to: addDays(last.from, days - 1) } : last;
    const revenue = revenueOf(book, bucket, currency);
    const total = amountOf(revenue.total.net) ?? 0;
    const word = WORDS[days] ?? String(days);
    const now = bucket.to === dayOf(book.now);
    return {
      key: bucket.from, label: bucket.label, name: bucket.name, total, subscription: amountOf(revenue.subscription.net) ?? 0, fees: amountOf(revenue.fees.net) ?? 0,
      note: days === 1 ? (now ? "Today" : "One day") : now ? `Last ${word.toLowerCase()} days` : `${word} days`,
      missing: revenue.total.net.state === "incomplete" ? revenue.total.net.missing : 0,
      beforeName: cut ? (cut === last ? last.name : shortRange(cut)) : null, change: cut ? changeOf(total, amountOf(revenueOf(book, cut, currency).total.net) ?? 0) : null,
    };
  });
}

export type RevenueProps = {
  book: Book; sampleMissing: boolean; filters: Filters; view: View; query: TransactionQuery;
  controls: ReactNode; compare: ReactNode; loadSample: ReactNode; exempt: ReactNode; volume: CardVolume | null;
};

export function RevenueView({ book, sampleMissing, filters, view, query, controls, compare, loadSample, exempt, volume }: RevenueProps) {
  const { period, currency } = filters;
  const revenue = revenueOf(book, period, currency);
  const net = amountOf(revenue.total.net) ?? 0;
  const share = (figure: Figure) => (net > 0 && figure.state !== "failed" ? `${Math.round((figure.amount / net) * 100)}% of net collections` : "No net collections");
  const own = { source: query.source ?? undefined, way: query.way ?? undefined, q: query.q || undefined };
  const shownView = view === "period" ? undefined : view;
  const href = (over: Partial<Record<"source" | "way" | "q" | "page" | "view", string | undefined>>, hash = "#transactions") => "/admin/revenue" + filterQuery(filters, { ...own, view: shownView, ...over }) + hash;
  const list = findTransactions(book, filters, query);
  const everything = findTransactions(book, filters, { q: "", source: null, way: null });
  const recurring = recurringOf(book, standingAt(book, endOfDay(period.to)), currency);
  const recurringBefore = amountOf(recurringOf(book, standingAt(book, startOfDay(period.from)), currency).figure);
  const cost = costsOf(book, period, currency);
  const failed = revenue.total.net.state === "failed";
  const netKnown = canDraw(revenue.total.net, book);
  const unknown = historyUnknown(book);
  const lines = [["Subscriptions", revenue.subscription], ["Platform fees", revenue.fees], ["Total", revenue.total]] as const;
  return (
    <>
      <AdminHeader title="Revenue" facts={[longRange(period), currency, "Cash collected, excluding tax", ...(MODE_FACT[book.mode] ? [MODE_FACT[book.mode]] : [])]}
        actions={<>{controls}<a href={"/admin/revenue/export.csv" + filterQuery(filters, own)} className={actionClass()}>Export transactions</a></>} />
      <BookState book={book} sampleMissing={sampleMissing} compare={compare} loadSample={loadSample} />
      <StatStrip stats={[
        { label: "Hone revenue", value: moneyValue(revenue.total.net, book), ...noteOf(revenue.total.net, book, "After refunds and reversals", "good") },
        { label: "Subscriptions", value: moneyValue(revenue.subscription.net, book), ...noteOf(revenue.subscription.net, book, share(revenue.subscription.net)) },
        { label: "Platform fees", value: moneyValue(revenue.fees.net, book), ...noteOf(revenue.fees.net, book, share(revenue.fees.net)) },
        { label: "Refunds & reversals", value: moneyValue(revenue.total.returned, book, (f) => (f.state === "failed" ? "Unknown" : moneyText(-f.amount))), ...noteOf(revenue.total.returned, book, "Already deducted", "warn") },
      ]} />
      {!canDraw(revenue.total.net, book) ? null : <SourceBreakdown key={view + period.from + period.to + currency} bars={barsOf(book, filters, view)} controls={
        <nav aria-label="Chart steps" className="flex gap-1 text-[0.8125rem]">{VIEWS.map((v) => <Link key={v} href={href({ view: v === "period" ? undefined : v }, "")} scroll={false} aria-current={v === view ? "true" : undefined} className={cx("inline-flex min-h-[44px] items-center rounded px-2.5 sm:min-h-7", FOCUS_RING, v === view ? "bg-surface-sunken font-bold" : "text-fg-muted hover:text-fg")}>{VIEW_NAME[v]}</Link>)}</nav>} />}
      <section className="mt-[1.375rem]">
        <SectionHead title="How the total adds up" action={<ArrowLink href={"/admin/taxes" + filterQuery(filters)}>View taxes separately</ArrowLink>} />
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <thead><tr><th scope="col" className={TH}>Source</th>{["Collected", "Refunds / reversals", "Net"].map((h, i) => <th key={h} scope="col" className={cx(TH, SUM_WIDTHS[i], "text-right")}>{h}</th>)}</tr></thead>
            <tbody>
              {lines.map(([name, line]) => {
                const total = name === "Total";
                const cell = cx(TD, "sm:py-[0.59375rem]", total && "border-b-0 border-t-2 border-t-fg/60");
                return (
                  <tr key={name}>
                    <th scope="row" className={cx(cell, "text-left", total ? "font-bold" : "font-normal")}>{name}</th>
                    {[line.collected, line.returned].map((figure, i) => <td key={i} className={cx(cell, NUM)}>{moneyValue(figure, book)}</td>)}
                    <td className={cx(cell, NUM, total && "text-success-fg")}>{moneyValue(line.net, book)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <dl className="mt-6 grid gap-x-8 gap-y-4 border-t border-line pt-5 text-[0.9375rem] sm:grid-cols-2 xl:grid-cols-4">
        {([
          ["Revenue per paying studio", !netKnown || unknown || recurring.paying === 0 ? "Unknown" : moneyText(Math.round(net / recurring.paying)), unknown ? historyNote(book) : `${recurring.paying} paying on ${shortDay(period.to)}`],
          ["Recurring growth", unknown || recurring.figure.state === "failed" || recurringBefore === null ? "Unknown" : moneyText(recurring.figure.amount - recurringBefore, { sign: true }), "Monthly recurring, start to end of the period"],
          ["Stripe fees on subscriptions", cost !== null ? moneyText(cost) : notCompared(book) ? "Unknown" : "Not recorded", cost === null ? notCompared(book) ? NOT_CONFIRMED : `Stripe reported none in ${currency}` : "What Stripe kept, not deducted above"],
          ["Left after Stripe fees", cost === null || !netKnown ? "Unknown" : moneyText(net - cost), "Before Hone's other costs"],
        ] as const).map(([name, value, note]) => <div key={name}><dt className="font-bold text-fg-muted">{name}</dt><dd className="m-0"><span className="block text-xl font-bold leading-8">{value}</span><span className="text-[0.8125rem] text-fg-muted">{note}</span></dd></div>)}
      </dl>
      <Transactions list={list} all={everything.length} query={query} filters={filters} view={shownView} href={href} book={book} failed={failed} />
      {!failed && everything.length > 0 ? <ByStudio rows={revenueByStudio(everything)} href={href} /> : null}
      <section className="mt-8" aria-label="Card payments of studios">
        <SectionHead title="Card payments of studios" />
        <p className="max-w-[65ch] pt-3 text-sm text-fg-muted">What clients paid studios by card through Hone in this period, before refunds. This money belongs to the studios. It is not Hone revenue and is in no figure above.</p>
        {volume === null ? <p className="py-4 text-[0.9375rem] font-bold text-danger-fg">Unknown. It could not be read.</p> : (
          <p className="py-3 text-[0.9375rem]"><span className="block text-xl font-bold leading-8">{moneyText(volume.cents)}</span><span className="text-[0.8125rem] text-fg-muted">{countText(volume.payments, "card payment")} at {countText(volume.studios, "studio")}</span></p>
        )}
      </section>
      {exempt}
      <Meaning terms={[
        ["Subscriptions", "What studios paid for their plan, from Stripe's paid invoices, without the tax in it."],
        ["Platform fees", "The fee Hone really took from card payments of clients, from Hone's payment records. The payment itself belongs to the studio and is never counted as revenue."],
        ["Refunds and reversals", "Subscription refunds, disputes Hone lost, and fees given back. A returned fee counts on the day of its payment."],
        ["Not complete", "Stripe did not say how much of an amount is tax, or a returned fee was not compared with Stripe yet. The amount can still change."],
        ["Stripe fees", "The cost Stripe reports for each subscription payment. The cost of platform fees is not in Hone's records."],
        ["Days", "Whole days in Toronto. CAD and USD are never added together."],
      ]}><Compared book={book} compare={compare} /></Meaning>
    </>
  );
}

type Href = (over: Partial<Record<"source" | "way" | "q" | "page", string | undefined>>) => string;
function Transactions({ list, all, query, filters, view, href, book, failed }: { list: Transaction[]; all: number; query: TransactionQuery; filters: Filters; view: string | undefined; href: Href; book: Book; failed: boolean }) {
  const pages = Math.max(1, Math.ceil(list.length / PAGE_ROWS));
  const page = Math.min(query.page, pages);
  const kept = Object.fromEntries(new URLSearchParams(filterQuery(filters, { source: query.source ?? undefined, way: query.way ?? undefined, view })));
  const choices = [{ name: "Everything", over: { source: undefined, way: undefined }, here: !query.source && !query.way },
    ...Object.entries(SOURCES).map(([source, name]) => ({ name, over: { source, way: undefined }, here: query.source === source && !query.way })),
    { name: WAYS.back, over: { source: undefined, way: "back" }, here: query.way === "back" }];
  return (
    <section className="mt-8" aria-labelledby="transactions">
      <SectionHead id="transactions" title="Transactions" action={<span className="text-sm text-fg-muted">{failed || (all === 0 && notCompared(book)) ? "Unknown" : list.length === all ? all : `${list.length} of ${all}`}</span>} />
      <div className="flex flex-wrap items-center justify-between gap-4 py-3">
        <nav aria-label="Filter transactions" className="flex flex-wrap gap-1 text-sm">
          {choices.map((c) => <Link key={c.name} href={href({ ...c.over, page: undefined })} aria-current={c.here ? "true" : undefined} className={cx("inline-flex min-h-[44px] items-center rounded-md px-3 sm:min-h-9", FOCUS_RING, c.here ? "bg-surface-sunken font-bold" : "text-fg-muted hover:text-fg")}>{c.name}</Link>)}
        </nav>
        <SearchBox action="/admin/revenue#transactions" value={query.q} placeholder="Find a studio or invoice" kept={kept} className="w-full sm:w-[17.125rem]" />
      </div>
      {failed ? <p className="border-t border-line py-5 text-fg-muted">The transactions could not be read.</p> : list.length === 0 ? <p className="border-t border-line py-5 text-fg-muted">{all === 0 ? notCompared(book) ? `Unknown. ${NOT_CONFIRMED}.` : "No transactions in this period and currency." : "Nothing fits this search."}</p> : (
        <div role="region" aria-label="Transactions table" tabIndex={0} className={cx("overflow-x-auto border-t border-line", FOCUS_RING)}>
          <table className={TABLE}>
            <thead><tr>{["Date", "Studio", "Type"].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}{["Total with tax", "Tax", "Hone revenue"].map((h) => <th key={h} scope="col" className={cx(TH, "text-right")}>{h}</th>)}<th scope="col" className={TH}>Record</th></tr></thead>
            <tbody>
              {list.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS).map(({ entry: e, studio }) => {
                const revenue = signedNet(e);
                const tax = signedTax(e);
                return (
                  <tr key={e.id}>
                    <td className={cx(TD, "whitespace-nowrap")}>{shortDay(dayOf(e.at))}</td>
                    <th scope="row" className={cx(TD, "min-w-40 text-left font-bold")}>{e.studioId && book.mode !== "sample" ? <Link href={"/admin/studios/" + e.studioId} className={cx("rounded-sm hover:underline", FOCUS_RING)}>{studio}</Link> : studio}</th>
                    <td className={cx(TD, "whitespace-nowrap")}>{kindName(e)}</td>
                    <td className={cx(TD, NUM)}>{moneyText(e.totalCents, { exact: true })}</td>
                    <td className={cx(TD, NUM)}>{tax === null ? "Unknown" : moneyText(tax, { exact: true })}</td>
                    <td className={cx(TD, NUM)}>{revenue === null ? "Unknown" : moneyText(revenue, { exact: true })}</td>
                    <td className={cx(TD, "whitespace-nowrap text-sm")}>{e.source === "subscription" && book.mode !== "sample" ? <a href={stripePage(book.mode === "live", "invoices", e.record)} target="_blank" rel="noreferrer" className={cx("rounded-sm font-bold text-success-fg hover:underline", FOCUS_RING)}>Open in Stripe</a> : <span className="admin-mono text-xs text-fg-muted">{e.record}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} pages={pages} href={(n) => href({ page: n > 1 ? String(n) : undefined })} label="Pages of transactions" />
    </section>
  );
}

const STUDIOS_SHOWN = 10;
function ByStudio({ rows, href }: { rows: ReturnType<typeof revenueByStudio>; href: Href }) {
  const table = (list: typeof rows) => (
    <div className="overflow-x-auto">
      <table aria-label="Revenue by studio" className={TABLE}>
        <thead><tr><th scope="col" className={TH}>Studio</th>{["Subscription", "Platform fees", "Net"].map((h) => <th key={h} scope="col" className={cx(TH, "text-right")}>{h}</th>)}</tr></thead>
        <tbody>{list.map((r) => <tr key={r.id ?? "removed"}><th scope="row" className={cx(TD, "text-left font-bold")}><Link href={href({ q: r.name, source: undefined, way: undefined, page: undefined })} className={cx("rounded-sm hover:underline", FOCUS_RING)}>{r.name}</Link>{r.missing > 0 ? <span className="block text-[0.8125rem] font-normal text-warning-fg">{r.missing} not complete</span> : null}</th>{[r.subscription, r.fees, r.net].map((cents, i) => <td key={i} className={cx(TD, NUM)}>{moneyText(cents, { exact: true })}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
  return (
    <section className="mt-8">
      <SectionHead title="By studio" action={<span className="text-sm text-fg-muted">{rows.length}</span>} />
      {table(rows.slice(0, STUDIOS_SHOWN))}
      {rows.length > STUDIOS_SHOWN ? <details><summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm text-sm font-bold text-success-fg", FOCUS_RING)}>Show {rows.length - STUDIOS_SHOWN} more</summary>{table(rows.slice(STUDIOS_SHOWN))}</details> : null}
    </section>
  );
}
