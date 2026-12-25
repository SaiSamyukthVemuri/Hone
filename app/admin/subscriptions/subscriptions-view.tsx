import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, actionClass, Card, Meaning, NUM, Pager, PARTS, SearchBox, ShareBar, StatStrip, Swatch, TABLE, Tabs, Tag, TD, TH, type InkTone } from "@/components/admin/kit";
import { BookState, Compared, historyNote, MODE_FACT, moneyValue, noteOf } from "@/components/admin/book-state";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { eligibleOf, historyUnknown, movementOf, recurringOf, standingAt, subscriptionRows, SUBSCRIPTION_GROUPS, type Book, type Rate, type SubscriptionGroup } from "@/lib/admin/business/definitions";
import type { SampleGap } from "@/lib/admin/business/book-reads";
import { countText, moneyText, percentText } from "@/lib/admin/business/format";
import { dayOf, endOfDay, filterQuery, fullDay, shortDay, shortMonth, type Filters } from "@/lib/admin/business/period";
import { GROUP_NAME, monthlyOf, nextDate, planName, renewalOf, studioWord, subscriptionList, type SubscriptionQuery } from "@/lib/admin/business/subscription-list";
import { PAGE_ROWS } from "@/lib/admin/business/transactions";
import { stripePage } from "@/lib/admin/stripe-page";
import { MoreGroups } from "./more-groups";

const MAIN: readonly SubscriptionGroup[] = ["paying", "past_due", "paused", "free", "canceled"];
const RATE = { studio: { name: "Studio", color: 0 }, solo: { name: "Solo", color: 1 }, custom: { name: "$1 offer", color: 2 } } as const;

export type SubscriptionsProps = {
  book: Book; sampleGap: SampleGap; filters: Filters; query: SubscriptionQuery; controls: ReactNode; compare: ReactNode; loadSample: ReactNode; held: ReactNode;
};

export function SubscriptionsView({ book, sampleGap, filters, query, controls, compare, loadSample, held }: SubscriptionsProps) {
  const { period, currency } = filters;
  const at = standingAt(book, endOfDay(period.to));
  const recurring = recurringOf(book, at, currency);
  const move = movementOf(book, period);
  const { rows, counts } = subscriptionList(book, at, query, move.lost);
  const sample = book.mode === "sample";
  const unknown = historyUnknown(book);
  const noted = (note: string, tone: InkTone = "muted") => (unknown ? { note: historyNote(book) } : { note, tone });
  const count = (n: number, sign = "") => (unknown ? "Unknown" : sign + n);
  const show = query.show === "paying" ? undefined : query.show;
  const href = (over: Record<string, string | undefined>) => "/admin/subscriptions" + filterQuery(filters, { show, q: query.q || undefined, ...over }) + "#studios";
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_ROWS));
  const page = Math.min(query.page, pages);
  const others = recurring.paying - recurring.rates.reduce((sum, r) => sum + r.count, 0);
  const extra = SUBSCRIPTION_GROUPS.filter((g) => !MAIN.includes(g) && (counts[g] > 0 || query.show === g));
  const tab = (g: SubscriptionGroup) => ({ key: g, label: GROUP_NAME[g], count: unknown ? null : counts[g], here: query.show === g, href: href({ show: g === "paying" ? undefined : g, page: undefined }) });
  const colorOf = (rate: Rate, i: number) => PARTS[recurring.rates.length > 3 ? i % PARTS.length : RATE[rate.plan].color]!;
  const steps: { name: string; value: string; color?: string }[] = [
    { name: shortDay(period.from), value: count(move.opening) },
    { name: "New", value: count(move.joined.length, "+"), color: "text-success-fg" },
    ...(move.returned.length > 0 ? [{ name: "Back", value: count(move.returned.length, "+"), color: "text-success-fg" }] : []),
    { name: "Lost", value: count(move.lost.length, "−"), color: "text-danger-fg" },
    ...(move.unpaid.length > 0 ? [{ name: "Unpaid", value: count(move.unpaid.length, "−"), color: "text-warning-fg" }] : []),
    { name: shortDay(period.to), value: count(move.closing) },
  ];
  return (
    <>
      <AdminHeader title="Subscriptions" facts={[fullDay(period.to), currency, ...(unknown ? [] : [countText(eligibleOf(subscriptionRows(book, at)).length, "studio")]), ...(MODE_FACT[book.mode] ? [MODE_FACT[book.mode]] : [])]}
        actions={<>{controls}<Link href={"/admin/revenue" + filterQuery(filters, { source: "subscription" }) + "#transactions"} className={actionClass()}>View billing history</Link></>} />
      <BookState book={book} sampleGap={sampleGap} compare={compare} loadSample={loadSample} />
      <StatStrip stats={[
        { label: "Recurring per month", unit: currency, value: unknown ? "Unknown" : moneyValue(recurring.figure, book), ...noteOf(recurring.figure, book, `${countText(recurring.inCurrency, "paying studio")} in ${currency}`, "good") },
        { label: "Auto-renewing", href: href({ show: "renewing", q: undefined }), value: count(recurring.renewing), ...noted(recurring.paying === 0 ? "No paying studios" : `${Math.round((recurring.renewing / recurring.paying) * 100)}% of paying studios, all currencies`, recurring.paying > 0 ? "good" : "muted") },
        { label: "Scheduled to end", href: href({ show: "ending", q: undefined }), value: count(recurring.ending), ...noted(recurring.ending > 0 ? "Still active, all currencies" : "None", recurring.ending > 0 ? "warn" : "muted") },
        { label: period.from.slice(0, 7) === period.to.slice(0, 7) ? "Paying studios lost in " + shortMonth(period.to) : "Paying studios lost", href: href({ show: "left", q: undefined }), value: count(move.lost.length), ...noted(move.churn === null ? "No studio paid at the start" : percentText(move.churn) + " paid studio churn") },
      ]} />
      <div className="mt-[1.375rem] grid gap-4 lg:grid-cols-[minmax(0,660fr)_minmax(0,397fr)]">
        <Card title="Paying studios by rate" className="pb-3.5">
          {recurring.rates.length === 0 ? <p className="py-4 text-[0.9375rem] text-fg-muted">{unknown ? "Unknown." : `No paying studios in ${currency}.`}</p> : (
            <>
              <div className="pt-4"><ShareBar label={recurring.rates.map((r) => `${RATE[r.plan].name}: ${r.count}`).join(", ")} parts={recurring.rates.map((r, i) => ({ key: r.key, value: r.count, color: colorOf(r, i) }))} /></div>
              <ul className="grid gap-x-9 gap-y-5 pt-5 sm:grid-cols-3">
                {recurring.rates.map((r, i) => (
                  <li key={r.key}>
                    <span className="flex items-center gap-2 text-[0.8125rem] text-fg-muted"><Swatch color={colorOf(r, i)} />{RATE[r.plan].name}</span>
                    <span className="admin-mono flex items-baseline justify-between gap-2 pt-3"><span className="whitespace-nowrap text-[0.9375rem]">{r.count} × {moneyText(r.monthlyCents)}</span><span className="text-base">{moneyText(r.cents)}</span></span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {recurring.figure.state === "value" && recurring.rates.length > 0 ? <p className="pt-2 text-[0.8125rem] text-fg-muted">At these rates that is {moneyText(recurring.figure.amount * 12)} a year, before tax. Twelve times one month, not money collected.</p> : null}
          {others > 0 ? <p className="pt-4 text-[0.8125rem] text-warning-fg">{countText(others, "paying studio")} in another currency or without a known price.</p> : null}
        </Card>
        <Card title="Paying studios">
          {unknown ? <p className="py-4 text-[0.9375rem] text-fg-muted">Unknown. {historyNote(book)}.</p> : <>
          <dl className={cx("grid gap-x-4 gap-y-3 pt-6", steps.length > 4 ? "grid-cols-3" : "grid-cols-4")}>
            {steps.map(({ name, value, color }, i) => <div key={i}><dt className="admin-mono text-xs uppercase leading-5 text-fg-muted">{name}</dt><dd className={cx("m-0 pt-1.5 text-[1.375rem] font-bold leading-8", color)}>{value}</dd></div>)}
          </dl>
          <p className="pt-4 text-sm text-fg-muted">{`${move.joined.length + move.returned.length} joined and ${move.lost.length} left ${period.key === "mtd" ? "this month" : "in this period"}.${move.unpaid.length > 0 ? ` ${countText(move.unpaid.length, "studio")} could not pay.` : ""}`}</p>
          </>}
        </Card>
      </div>
      {held}
      <section id="studios" aria-label="Studios" className="mt-6 scroll-mt-4">
        <div className="flex flex-wrap-reverse items-start justify-between gap-x-6 gap-y-2 border-b-2 border-line">
          <Tabs label="Kinds of access" tabs={MAIN.map(tab)} more={<MoreGroups tabs={extra.map(tab)} />} />
          <SearchBox action="/admin/subscriptions#studios" value={query.q} placeholder="Find a studio" className="mb-2 w-full sm:w-[22rem]" kept={Object.fromEntries(new URLSearchParams(filterQuery(filters, { show })))} />
        </div>
        {rows.length === 0 ? <p className="py-6 text-[0.9375rem] text-fg-muted">{query.q ? "No studio here has this name." : unknown && query.show !== "free" ? `Unknown. ${historyNote(book)}.` : `No studios under ${GROUP_NAME[query.show]}.`}</p> : (
          <div className="overflow-x-auto">
            <table className={cx(TABLE, "min-w-[44rem] [&_thead_th]:pt-[1.1875rem]")}>
              <thead><tr><th scope="col" className={TH}>Studio</th><th scope="col" className={TH}>Plan</th><th scope="col" className={cx(TH, "text-right")}>Monthly</th><th scope="col" className={cx(TH, "pl-[3.9375rem]")}>Renewal</th><th scope="col" className={TH}>Next date</th>{sample ? null : <th scope="col" className={TH}>Stripe</th>}</tr></thead>
              <tbody>
                {rows.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS).map((row) => {
                  const renewal = renewalOf(row);
                  const cents = monthlyOf(row);
                  const priced = row.change?.currency ?? currency;
                  return (
                    <tr key={row.studio.id} className="group/row relative">
                      <th scope="row" className={cx(TD, "w-[29.8%] py-[0.96875rem] text-left text-base font-bold")}>
                        {row.removed ? row.studio.name : <Link href={sample ? "/admin/revenue" + filterQuery(filters, { q: row.studio.name }) + "#transactions" : "/admin/studios/" + row.studio.id} className={cx("rounded-sm after:absolute after:inset-0 group-hover/row:text-success-fg", FOCUS_RING)}>
                          {row.studio.name}<span aria-hidden="true" className="ml-2.5 opacity-0 group-hover/row:opacity-100">→</span>
                        </Link>}
                        {studioWord(row) ? <span className="block text-sm font-normal text-fg-muted">{studioWord(row)}</span> : null}
                      </th>
                      <td className={cx(TD, "whitespace-nowrap")}>{planName(row)}</td>
                      <td className={cx(TD, NUM)}>{cents === null ? "Unknown" : moneyText(cents) + (priced === currency ? "" : " " + priced)}</td>
                      <td className={cx(TD, "pl-[3.9375rem]")}><Tag tone={renewal.tone}>{renewal.label}</Tag></td>
                      <td className={cx(TD, "w-[18%] whitespace-nowrap")}>{nextDate(row, dayOf(book.now))}</td>
                      {sample ? null : <td className={cx(TD, "relative z-10")}>{row.studio.subscription ? <a href={stripePage(book.mode === "live", "subscriptions", row.studio.subscription)} target="_blank" rel="noreferrer" className={cx("rounded-sm text-sm font-bold text-success-fg hover:underline", FOCUS_RING)}>Open<span className="sr-only"> {row.studio.name} in Stripe</span></a> : null}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager page={page} pages={pages} href={(n) => href({ page: n > 1 ? String(n) : undefined })} label="Pages of studios" />
      </section>
      <Meaning terms={[
        ["Paying", "The subscription runs and its last invoice was paid. A studio that is scheduled to end stays here until its last day."],
        ["Past due and paused", "Stripe could not take the payment. The studio can work for a week, then it is paused. Neither counts as paying, and neither counts as lost."],
        ["Recurring per month", "The monthly price each paying studio agreed to, before tax, in the chosen currency."],
        ["Paying studios lost", "Studios that paid at the start of the period and whose subscription has ended by its last day. A studio that joined and cancelled inside the period is not in it."],
        ["Cancelled", "Every studio whose subscription has ended by the last day of the period, also in earlier months."],
        ["Counts and currency", "Numbers of studios count every currency. Only the amounts and the rates follow the chosen one."],
        ["Free", "Access without a payment that Hone agreed to: complimentary, trial or grandfathered."],
        ["Studios in the title", "Every studio that can use Hone: paying, past due, paused and free. Hone's own studios are not counted."],
      ]}><Compared book={book} compare={compare} /></Meaning>
    </>
  );
}
