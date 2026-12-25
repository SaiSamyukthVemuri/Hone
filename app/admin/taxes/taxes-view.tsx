import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, actionClass, Card, Meaning, PARTS, ShareBar, StatStrip, Swatch, Tag } from "@/components/admin/kit";
import { BookState, canDraw, Compared, MODE_FACT, moneyValue, NOT_CONFIRMED, noteOf } from "@/components/admin/book-state";
import { PlaceFilter } from "@/components/admin/place-filter";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { notCompared, taxOf, type Book, type TaxPlace } from "@/lib/admin/business/definitions";
import type { SampleGap } from "@/lib/admin/business/book-reads";
import { countText, moneyText } from "@/lib/admin/business/format";
import { dayOf, filterQuery, longRange, shortDay, type Filters } from "@/lib/admin/business/period";
import { placeChoices, placeName, REGISTRATION_PLACES } from "@/lib/admin/business/places";
import { hiddenNumber, openInvoices, type TaxReviews } from "@/lib/admin/business/tax-reviews";
import { RegistrationPanel } from "./registration-panel";

const PLACES_SHOWN = 5;
export type TaxesProps = {
  book: Book; sampleGap: SampleGap; filters: Filters; place: string; registration: string; reviews: TaxReviews; controls: ReactNode; compare: ReactNode; loadSample: ReactNode; collection: ReactNode;
};

export function TaxesView({ book, sampleGap, filters, place, registration, reviews, controls, compare, loadSample, collection }: TaxesProps) {
  const { period, currency } = filters;
  const choices = placeChoices(book.entries.flatMap((e) => (e.source === "subscription" ? e.taxes.map((t) => t.place) : [])));
  const here = choices.find((c) => c.key === place) ?? null;
  const tax = taxOf(book, period, currency, here?.key ?? null);
  const own = { place: here?.key };
  const open = reviews.invoices && openInvoices(reviews.invoices).length;
  // Constraint: tax being off is learned from Stripe, so an empty list proves nothing before the comparison.
  const cleared = open === 0 && !notCompared(book);
  const total = tax.places.reduce((sum, p) => sum + Math.max(0, p.net), 0);
  const first = [registration, "CA"].find((key) => REGISTRATION_PLACES.some((p) => p.key === key))!;
  const row = (p: TaxPlace, i: number) => (
    <li key={p.place} className="flex min-h-[3.375rem] items-center gap-3.5 border-b border-line">
      <Swatch color={PARTS[i % PARTS.length]!} />
      <Link href={"/admin/taxes" + filterQuery(filters, { place: p.place })} className={cx("min-w-0 flex-1 rounded-sm text-base font-bold hover:underline", FOCUS_RING)}>{placeName(p.place)}</Link>
      <span className="admin-mono w-24 text-[0.9375rem] text-fg-muted">{total > 0 ? Math.round((Math.max(0, p.net) / total) * 100) + "%" : ""}</span>
      <span className="admin-mono w-24 text-right text-[1.0625rem]" title={`${moneyText(p.collected)} collected, ${moneyText(p.refunded)} refunded`}>{moneyText(p.net)}</span>
    </li>
  );
  return (
    <>
      <AdminHeader title="Taxes" facts={["Hone subscription invoices", longRange(period), currency, ...(MODE_FACT[book.mode] ? [MODE_FACT[book.mode]] : [])]}
        actions={<>{controls}<a href={"/admin/taxes/export.csv" + filterQuery(filters, own)} className={actionClass()}>Export tax summary</a></>} />
      <BookState book={book} sampleGap={sampleGap} compare={compare} loadSample={loadSample} />
      <StatStrip stats={[
        { label: "Tax collected", value: moneyValue(tax.collected, book), ...noteOf(tax.collected, book, "Paid invoices") },
        { label: "Refunded", value: moneyValue(tax.refunded, book), ...noteOf(tax.refunded, book, "Tax credits issued") },
        { label: "Net collected", value: moneyValue(tax.net, book), ...noteOf(tax.net, book, "After refunds", "good") },
        { label: "Remitted", value: "—", note: "No filing data" },
      ]} />
      <div className="mt-[1.4375rem] grid gap-5 lg:grid-cols-[minmax(0,595fr)_minmax(0,460fr)]">
        <div className="flex min-w-0 flex-col">
          <Card title="Net tax by jurisdiction" action={<PlaceFilter places={choices} here={here} />} className="flex flex-1 flex-col pb-7 pt-[1rem]">
            {tax.places.length === 0 ? <p className="py-6 text-[0.9375rem] text-fg-muted">{tax.net.state === "failed" ? "Could not be read." : !canDraw(tax.net, book) ? `Unknown. ${noteOf(tax.net, book, NOT_CONFIRMED).note}.` : `No tax was collected in ${here ? here.name + " in " : ""}this period in ${currency}.`}</p> : (
              <>
                <div className="pb-4 pt-[1.6875rem]"><ShareBar label={tax.places.map((p) => `${placeName(p.place)}: ${moneyText(p.net)}`).join(", ")} parts={tax.places.map((p, i) => ({ key: p.place, value: p.net, color: PARTS[i % PARTS.length]! }))} /></div>
                <ul>{tax.places.slice(0, PLACES_SHOWN).map(row)}</ul>
                {tax.places.length > PLACES_SHOWN ? <details><summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm text-sm font-bold text-success-fg", FOCUS_RING)}>Show {tax.places.length - PLACES_SHOWN} more</summary><ul>{tax.places.slice(PLACES_SHOWN).map((p, i) => row(p, i + PLACES_SHOWN))}</ul></details> : null}
              </>
            )}
            {tax.unplaced !== 0 ? <p className="pt-3 text-sm text-warning-fg">{moneyText(tax.unplaced)} is in the total, but Stripe did not say which place it belongs to.</p> : null}
            <section aria-labelledby="invoices-title" className="mt-auto pt-8">
              <div className="flex items-center justify-between gap-4 pr-2.5">
                <h2 id="invoices-title" className="text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">Invoices to review</h2>
                {open === null ? <Tag tone="danger">Could not be read</Tag> : open > 0 ? <Tag tone="warning">{open} open</Tag> : cleared ? <Tag tone="success">None open</Tag> : <Tag tone="neutral">Unknown</Tag>}
              </div>
              <p className="mt-4 max-w-[21.5rem] text-base leading-[1.5625rem]">{cleared ? "Every invoice that was paid without tax has been reviewed." : open === 0 ? "Compare with Stripe first. Then Hone can say whether an invoice was paid without tax." : "Tax was off when these invoices were paid. Check whether any need a correction."}</p>
              <Link href="/admin/taxes/invoices" className={cx(actionClass(open === 0 ? "light" : "dark"), "mt-[3.875rem]")}>{open ? `Review ${countText(open, "invoice")}` : "See all reviews"}</Link>
            </section>
          </Card>
        </div>
        <RegistrationPanel key={first} places={REGISTRATION_PLACES} first={first} reviewed={reviews.registrations && reviews.registrations.map((r) => ({ place: r.place, entity: r.entity, type: r.type, number: hiddenNumber(r.number), effectiveOn: r.effectiveOn, day: shortDay(dayOf(r.at)) }))} />
      </div>
      {collection}
      <Meaning terms={[
        ["Tax collected", "The tax in subscription invoices that studios paid in this period, as Stripe calculated it. Platform fees and what clients pay studios are not part of it."],
        ["Refunded", "The tax part of refunds and credits. When Stripe does not say how much of a refund is tax, the figure is marked as not complete."],
        ["Remitted", "Hone has no record of tax filings, so it shows no amount here and none as outstanding."],
        ["Invoices to review", "Every paid subscription invoice on which Stripe added no tax because tax was off, from any date and in any currency."],
        ["Registration", "What you confirmed about Hone's own registration. It registers nothing with a government and starts no collection."],
        ["Days", "Whole days in Toronto. CAD and USD are never added together."],
      ]}>
        <p className="pb-3"><a href={"/admin/taxes/export.csv" + filterQuery(filters, { ...own, records: "1" })} className={cx("rounded-sm font-bold text-success-fg hover:underline", FOCUS_RING)}>Export every tax record of this period</a>, one line for each invoice and tax.</p>
        <Compared book={book} compare={compare} />
      </Meaning>
    </>
  );
}
