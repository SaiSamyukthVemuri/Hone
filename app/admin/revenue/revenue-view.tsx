import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, actionClass, ArrowLink, Choice, Meaning, NUM, Pager, PhoneFacts, SearchBox, SectionHead, StatStrip, TABLE, TD, TH } from "@/components/admin/kit";
import { BookState, canDraw, Compared, historyNote, MODE_FACT, moneyValue, NOT_CONFIRMED, NotComplete, noteOf, OtherCurrencies } from "@/components/admin/book-state";
import { SourceBreakdown, type SourceBar } from "@/components/admin/charts";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { addDays } from "@/lib/booking/tz";
import { amountOf, changeOf, costsOf, historyUnknown, missingOf, notCompared, recurringOf, revenueOf, signedNet, signedTax, standingAt, type Book, type Figure } from "@/lib/admin/business/definitions";
import type { SampleGap } from "@/lib/admin/business/book-reads";
import type { CardVolume } from "@/lib/admin/business/card-volume";
import { countText, moneyText, tenureText } from "@/lib/admin/business/format";
import { bucketsOf, dated, dayOf, daysIn, endOfDay, filterQuery, longRange, shortDay, shortRange, startOfDay, VIEWS, type Filters, type View } from "@/lib/admin/business/period";
import { findTransactions, kindName, PAGE_ROWS, SOURCES, WAYS, type Transaction, type TransactionQuery } from "@/lib/admin/business/transactions";
import { findStudioRevenue, knownAmount, REVENUE_SORTS, revenueByStudio, ROWS_FIRST, type StudioRevenue, type StudioRevenueQuery } from "@/lib/admin/business/studio-revenue";
import { sortKey, sortOptions } from "@/lib/admin/studio-find";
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
    const total = amountOf(revenue.total.net);
    const before = cut ? amountOf(revenueOf(book, cut, currency).total.net) : null;
    const word = WORDS[days] ?? String(days);
    const now = bucket.to === dayOf(book.now);
    return {
      key: bucket.from, label: bucket.label, name: bucket.name, total, subscription: amountOf(revenue.subscription.net), fees: amountOf(revenue.fees.net),
      note: days === 1 ? (now ? "Today" : "One day") : now ? `Last ${word.toLowerCase()} days` : `${word} days`,
      missing: missingOf(revenue.total.net),
      beforeName: cut ? (cut === last ? last.name : shortRange(cut)) : null, change: total !== null && before !== null ? changeOf(total, before) : null,
    };
  });
}

export type RevenueProps = {
  book: Book; sampleGap: SampleGap; filters: Filters; view: View; query: TransactionQuery; studioQuery: StudioRevenueQuery;
  controls: ReactNode; compare: ReactNode; loadSample: ReactNode; exempt: ReactNode; volume: CardVolume | null;
};

export function RevenueView({ book, sampleGap, filters, view, query, studioQuery, controls, compare, loadSample, exempt, volume }: RevenueProps) {
  const { period, currency } = filters;
  const revenue = revenueOf(book, period, currency);
  const net = amountOf(revenue.total.net) ?? 0;
  const share = (figure: Figure) => (net > 0 && amountOf(figure) !== null ? `${Math.round((amountOf(figure)! / net) * 100)}% of net collections` : "No net collections");
  const own = { source: query.source ?? undefined, way: query.way ?? undefined, q: query.q || undefined };
  const kept: Kept = {
    ...own, view: view === "period" ? undefined : view, studio: studioQuery.studio || undefined, sort: studioQuery.by === "total-desc" ? undefined : studioQuery.by,
    rows: studioQuery.rows === ROWS_FIRST ? undefined : String(studioQuery.rows),
  };
  const href: Href = (over, hash = "#transactions") => "/admin/revenue" + filterQuery(filters, { ...kept, ...over }) + hash;
  const hidden = (...without: (keyof Kept)[]) => Object.fromEntries(new URLSearchParams(filterQuery(filters, { ...kept, ...Object.fromEntries(without.map((name) => [name, undefined])) })));
  const list = findTransactions(book, filters, query);
  const everything = findTransactions(book, filters, { q: "", source: null, way: null });
  const recurring = recurringOf(book, standingAt(book, endOfDay(period.to)), currency);
  const recurringBefore = recurringOf(book, standingAt(book, startOfDay(period.from)), currency).figure;
  const partly = revenue.total.net.state === "incomplete" ? `${countText(revenue.total.net.missing, "record")} not complete` : null;
  const cost = costsOf(book, period, currency);
  const failed = revenue.total.net.state === "failed";
  const netKnown = canDraw(revenue.total.net, book);
  const unknown = historyUnknown(book);
  const lines = [["Subscriptions", revenue.subscription], ["Platform fees", revenue.fees], ["Total", revenue.total]] as const;
  return (
    <>
      <AdminHeader title="Revenue" facts={[longRange(period), currency, "Cash collected, excluding tax", ...(MODE_FACT[book.mode] ? [MODE_FACT[book.mode]] : [])]}
        actions={<>{controls}<a href={"/admin/revenue/export.csv" + filterQuery(filters, own)} className={actionClass()}>Export transactions</a></>} />
      <BookState book={book} sampleGap={sampleGap} compare={compare} loadSample={loadSample} />
      <StatStrip stats={[
        { label: "Hone revenue", unit: currency, value: moneyValue(revenue.total.net, book), ...noteOf(revenue.total.net, book, "After refunds and reversals", "good") },
        { label: "Subscription revenue", unit: currency, value: moneyValue(revenue.subscription.net, book), ...noteOf(revenue.subscription.net, book, share(revenue.subscription.net)) },
        { label: "Platform fees", unit: currency, value: moneyValue(revenue.fees.net, book), ...noteOf(revenue.fees.net, book, share(revenue.fees.net)) },
        { label: "Refunds & reversals", unit: currency, value: moneyValue(revenue.total.returned, book, (f) => (amountOf(f) === null ? "Unknown" : moneyText(-amountOf(f)!))), ...noteOf(revenue.total.returned, book, "Already deducted", "warn") },
      ]} />
      <OtherCurrencies book={book} filters={filters} path="/admin/revenue" />
      <dl aria-label="What each amount is" className="mt-4 grid gap-x-8 gap-y-3 text-[0.8125rem] leading-5 text-fg-muted md:grid-cols-3">
        {[["Subscription revenue", "What studios pay Hone for their plan, before tax."], ["Platform fees", "The small part Hone keeps of each card payment a client makes to a studio."], ["Studio payment volume", "What clients pay studios by card. It belongs to the studios and is never Hone revenue."]].map(([name, text]) => <div key={name}><dt className="font-bold text-fg">{name}</dt><dd className="m-0">{text}</dd></div>)}
      </dl>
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
                    {[line.collected, line.returned].map((figure, i) => <td key={i} className={cx(cell, NUM)}>{moneyValue(figure, book)}<NotComplete figure={figure} /></td>)}
                    <td className={cx(cell, NUM, total && "text-success-fg")}>{moneyValue(line.net, book)}<NotComplete figure={line.net} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <dl className="mt-6 grid gap-x-8 gap-y-4 border-t border-line pt-5 text-[0.9375rem] sm:grid-cols-2 xl:grid-cols-4">
        {([
          ["Revenue per paying studio", !netKnown || unknown ? "Unknown" : recurring.inCurrency === 0 ? "None" : moneyText(Math.round(net / recurring.inCurrency)), unknown ? historyNote(book) : partly ?? `${recurring.inCurrency} paying in ${currency} on ${shortDay(period.to)}`],
          ["Recurring growth", unknown || recurring.figure.state !== "value" || recurringBefore.state !== "value" ? "Unknown" : moneyText(recurring.figure.amount - recurringBefore.amount, { sign: true }), "Monthly recurring, start to end of the period"],
          ["Stripe fees on subscriptions", cost !== null ? moneyText(cost) : notCompared(book) ? "Unknown" : "Not recorded", cost === null ? notCompared(book) ? NOT_CONFIRMED : `Stripe reported none in ${currency}` : "What Stripe kept, not deducted above"],
          ["Left after Stripe fees", cost === null || !netKnown ? "Unknown" : moneyText(net - cost), partly ?? "Before Hone's other costs"],
        ] as const).map(([name, value, note]) => <div key={name}><dt className="font-bold text-fg-muted">{name}</dt><dd className="m-0"><span className="block text-xl font-bold leading-8">{value}</span><span className="text-[0.8125rem] text-fg-muted">{note}</span></dd></div>)}
      </dl>
      <ByStudio book={book} filters={filters} query={studioQuery} kept={hidden("studio", "sort", "rows")} href={href} failed={failed} />
      <Transactions list={list} all={everything.length} query={query} kept={hidden("q")} href={href} book={book} failed={failed} />
      <section className="mt-8" aria-label="Studio payment volume">
        <SectionHead title="Studio payment volume" />
        <p className="max-w-[65ch] pt-3 text-sm text-fg-muted">What clients paid studios by card through Hone in this period, before refunds. This money belongs to the studios. It is not Hone revenue and is in no figure above.</p>
        {volume === null ? <p className="py-4 text-[0.9375rem] font-bold text-danger-fg">Unknown. It could not be read.</p> : (
          <p className="py-3 text-[0.9375rem]"><span className="block text-xl font-bold leading-8">{moneyText(volume.cents)} {currency}</span><span className="text-[0.8125rem] text-fg-muted">{countText(volume.payments, "card payment")} at {countText(volume.studios, "studio")}</span></p>
        )}
      </section>
      {exempt}
      <Meaning terms={[
        ["Subscriptions", "What studios paid for their plan, from Stripe's paid invoices, without the tax in it."],
        ["Platform fees", "The fee Hone really took from card payments of clients, from Hone's payment records. The payment itself belongs to the studio and is never counted as revenue."],
        ["Refunds and reversals", "Subscription refunds, disputes Hone lost, and fees given back. A returned fee counts on the day of its payment."],
        ["Not complete", "Stripe did not say how much of an amount is tax, or a returned fee was not compared with Stripe yet. The amount can still change. When nothing of it is known, it says Unknown."],
        ["Stripe fees", "The cost Stripe reports for each subscription payment. The cost of platform fees is not in Hone's records."],
        ["Lifetime", "Everything Hone recorded for the studio in the chosen currency, after refunds and without tax."],
        ["Customer for", "From the first paid subscription invoice in any currency until today, or until the subscription ended. First paid and last payment count every currency too."],
        ["Incomplete history", "Hone could not confirm every payment of this studio with Stripe. The real amount can be higher. Zero is shown only when it is confirmed."],
        ["Days", "Whole days in Toronto. CAD and USD are never added together."],
      ]}><Compared book={book} compare={compare} /></Meaning>
    </>
  );
}

type Kept = Partial<Record<"source" | "way" | "q" | "view" | "studio" | "sort" | "rows", string | undefined>>;
type Href = (over: Kept & { page?: string }, hash?: string) => string;
function Transactions({ list, all, query, kept, href, book, failed }: { list: Transaction[]; all: number; query: TransactionQuery; kept: Record<string, string>; href: Href; book: Book; failed: boolean }) {
  const pages = Math.max(1, Math.ceil(list.length / PAGE_ROWS));
  const page = Math.min(query.page, pages);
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
        <SearchBox action="/admin/revenue#transactions" value={query.q} placeholder="Find a studio or invoice" kept={kept} className="w-full sm:w-[24rem]" />
      </div>
      {failed ? <p className="border-t border-line py-5 text-fg-muted">The transactions could not be read.</p> : list.length === 0 ? <p className="border-t border-line py-5 text-fg-muted">{all === 0 ? notCompared(book) ? `Unknown. ${NOT_CONFIRMED}.` : "No transactions in this period and currency." : "Nothing fits this search."}</p> : (
        <div role="region" aria-label="Transactions table" tabIndex={0} className={cx("overflow-x-auto border-t border-line", FOCUS_RING)}>
          <table className={TABLE}>
            <thead><tr>{["Date", "Studio", "Type"].map((h) => <th key={h} scope="col" className={cx(TH, h !== "Studio" && "max-sm:hidden")}>{h}</th>)}{["Total with tax", "Tax", "Hone revenue"].map((h) => <th key={h} scope="col" className={cx(TH, "text-right max-sm:hidden")}>{h}</th>)}<th scope="col" className={cx(TH, "max-sm:hidden")}>Record</th></tr></thead>
            <tbody>
              {list.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS).map(({ entry: e, studio }) => {
                const revenue = signedNet(e);
                const tax = signedTax(e);
                const total = moneyText(e.totalCents, { exact: true });
                const taxText = tax === null ? "Unknown" : moneyText(tax, { exact: true });
                const kept = revenue === null ? "Unknown" : moneyText(revenue, { exact: true });
                const record = e.source === "subscription" && book.mode !== "sample"
                  ? <a href={stripePage(book.mode === "live", "invoices", e.record)} target="_blank" rel="noreferrer" className={cx("rounded-sm font-bold text-success-fg hover:underline max-sm:inline-flex max-sm:min-h-[44px] max-sm:items-center", FOCUS_RING)}>Open in Stripe</a>
                  : <span className="admin-mono text-xs text-fg-muted">{e.record}</span>;
                return (
                  <tr key={e.id}>
                    <td className={cx(TD, "whitespace-nowrap max-sm:hidden")}>{shortDay(dayOf(e.at))}</td>
                    <th scope="row" className={cx(TD, "min-w-40 text-left font-bold")}>
                      {e.studioId && book.mode !== "sample" ? <Link href={"/admin/studios/" + e.studioId} className={cx("rounded-sm hover:underline", FOCUS_RING)}>{studio}</Link> : studio}
                      <span className="block text-sm font-normal text-fg-muted sm:hidden">{shortDay(dayOf(e.at))}, {kindName(e)}</span>
                      <PhoneFacts facts={[["Hone revenue", <b key="kept">{kept}</b>], ["Total with tax", total], ["Tax", taxText], ["Record", record]]} />
                    </th>
                    <td className={cx(TD, "whitespace-nowrap max-sm:hidden")}>{kindName(e)}</td>
                    {[total, taxText, kept].map((text, n) => <td key={n} className={cx(TD, NUM, "max-sm:hidden")}>{text}</td>)}
                    <td className={cx(TD, "whitespace-nowrap text-sm max-sm:hidden")}>{record}</td>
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

function ByStudio({ book, filters, query, kept, href, failed }: { book: Book; filters: Filters; query: StudioRevenueQuery; kept: Record<string, string>; href: Href; failed: boolean }) {
  const { currency } = filters;
  const list = findStudioRevenue(revenueByStudio(book, filters), query);
  const never = (r: StudioRevenue) => (r.history === "complete" ? "Not yet" : "Unknown");
  const amount = (r: StudioRevenue, figure: Figure) => { const known = knownAmount(r, figure); return known === null ? "Unknown" : <>{moneyText(known, { exact: true })}<NotComplete figure={figure} /></>; };
  const sums = (r: StudioRevenue) => ({
    subscription: ["Subscription, this period", amount(r, r.period.subscription)], fees: ["Platform fees, this period", amount(r, r.period.fees)], total: ["Total, this period", amount(r, r.period.total)],
    tenure: ["Customer for", r.tenureDays === null ? never(r) : tenureText(r.tenureDays)], paid: ["Last payment", r.lastPaidAt ? dated(r.lastPaidAt) : never(r)],
  } as const);
  const key = sortKey(query.by);
  const first = key === "lifetime" || key === "activity" || key === "added" || key === "name" ? "total" : key;
  return (
    <section className="mt-8" aria-labelledby="by-studio">
      <SectionHead id="by-studio" title="By studio" action={failed ? null : <span className="text-sm text-fg-muted">{list.found === list.all ? list.all : `${list.found} of ${list.all}`}</span>} />
      <SearchBox action="/admin/revenue#by-studio" name="studio" value={query.studio} placeholder="Find a studio" kept={kept} className="grid gap-3 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-end">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1"><Choice name="sort" label="Sort by" value={query.by} options={sortOptions(REVENUE_SORTS)} /></div>
          <button type="submit" className={actionClass("light", "px-5")}>Apply</button>
        </div>
      </SearchBox>
      {failed ? <p className="border-t border-line py-5 text-fg-muted">Unknown. The money could not be read.</p> : list.shown.length === 0 ? (
        <p className="border-t border-line py-5 text-fg-muted">
          {query.studio ? `No studio with this name has paid Hone in ${currency}. ` : notCompared(book) ? `Unknown. ${NOT_CONFIRMED}.` : `No studio has paid Hone in ${currency}.`}
          {query.studio ? <ArrowLink href={"/admin/studios?" + new URLSearchParams({ q: query.studio })}>Search all studios</ArrowLink> : null}
        </p>
      ) : (
        <div role="region" aria-label="Revenue by studio table" tabIndex={0} className={cx("overflow-x-auto border-t border-line", FOCUS_RING)}>
          <table aria-label={`Revenue by studio in ${currency}`} className={cx(TABLE, "sm:min-w-[64rem]")}>
            <thead><tr><th scope="col" className={TH}>Studio</th>{["Subscription", "Platform fees", "Total", "Lifetime"].map((h) => <th key={h} scope="col" className={cx(TH, "text-right max-sm:hidden")}>{h}</th>)}{["First paid", "Customer for", "Last payment"].map((h) => <th key={h} scope="col" className={cx(TH, "pl-4 max-sm:hidden")}>{h}</th>)}</tr></thead>
            <tbody>{list.shown.map((r, i) => (
              <tr key={r.id ?? "removed"}>
                <th scope="row" className={cx(TD, "relative text-left font-bold sm:min-w-[17rem]", list.ranked && "pl-9")}>
                  {list.ranked ? <span className="admin-mono absolute left-0.5 text-sm font-normal text-fg-muted">{i + 1}</span> : null}
                  <Link href={href({ q: r.name, source: undefined, way: undefined })} className={cx("rounded-sm hover:underline", FOCUS_RING)}>{r.name}</Link>
                  <span className="block text-[0.8125rem] font-normal leading-5 text-fg-muted">{r.addedAt ? `Added ${dated(r.addedAt)}` : "No longer in Hone"}{!r.addedAt ? "" : r.lastActivityAt === "unknown" ? ", last activity unknown" : r.lastActivityAt ? `, last active ${dated(r.lastActivityAt)}` : ", no activity yet"}</span>
                  {r.history !== "complete" ? <span className="block text-[0.8125rem] font-normal text-warning-fg">Incomplete history</span> : null}
                  {missingOf(r.lifetime.total) > 0 ? <span className="block text-[0.8125rem] font-normal text-warning-fg">{countText(missingOf(r.lifetime.total), "record")} not complete</span> : null}
                  {r.plan ? <span className="block text-[0.8125rem] font-normal text-fg-muted">{r.plan.ended ? "Paid" : "Pays"} its plan in {r.plan.currency}</span> : null}
                  <PhoneFacts facts={[sums(r)[first], ["Lifetime", amount(r, r.lifetime.total)]]} />
                </th>
                {[r.period.subscription, r.period.fees, r.period.total, r.lifetime.total].map((figure, n) => <td key={n} className={cx(TD, NUM, "max-sm:hidden", n === 2 && "font-bold")}>{amount(r, figure)}</td>)}
                <td className={cx(TD, "whitespace-nowrap pl-4 max-sm:hidden")}>{r.firstPaidAt ? dated(r.firstPaidAt) : never(r)}</td>
                <td className={cx(TD, "whitespace-nowrap pl-4 max-sm:hidden")}>{sums(r).tenure[1]}</td>
                <td className={cx(TD, "whitespace-nowrap pl-4 max-sm:hidden")}>{sums(r).paid[1]}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {!failed && list.more > 0 ? (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-4">
          <Link href={href({ rows: String(query.rows + list.more) }, "")} scroll={false} className={actionClass("light", "px-5")}>Show {list.more} more</Link>
          <span role="status" className="text-sm text-fg-muted">{list.shown.length} of {countText(list.found, "studio")} shown</span>
        </p>
      ) : null}
    </section>
  );
}
