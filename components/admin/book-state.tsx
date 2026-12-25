import type { ReactNode } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { amountOf, currenciesOf, missingOf, notCompared, revenueOf, type Book, type Figure } from "@/lib/admin/business/definitions";
import type { SampleGap } from "@/lib/admin/business/book-reads";
import { countText, figureText, moneyText } from "@/lib/admin/business/format";
import { filterQuery, REPORT_TIME_ZONE, type Filters } from "@/lib/admin/business/period";
import { ArrowLink, Notice, type InkTone } from "./kit";

const NAMES: Record<string, string> = { money: "Hone's money", subscriptions: "the history of subscriptions", people: "the people in studios", "renewal dates": "the renewal dates" };

export function BookState({ book, sampleGap, compare, loadSample }: { book: Book; sampleGap: SampleGap; compare: ReactNode; loadSample: ReactNode }) {
  const { compared, unread } = book;
  return (
    <>
      {sampleGap === "missing" ? <Notice tone="info" title="You see the real records of this test site"><p className="mb-2">You chose the sample data, but none is loaded.</p>{loadSample}</Notice>
        : sampleGap === "unreadable" ? <Notice tone="danger" title="The sample data could not be read">You see the real records of this test site instead. Reload the page to try again.</Notice> : null}
      {unread.length > 0 ? <Notice tone="danger" title={`Could not read: ${unread.map((name) => NAMES[name] ?? name).join(", ")}`}>These figures show as unknown, never as zero. Reload the page to try again.</Notice> : null}
      {compared.state === "never" ? <Notice title="Hone has not compared its record with Stripe yet"><p className="mb-2">Subscription money and tax can be missing until then.</p>{compare}</Notice>
        : compared.state === "failed" ? <Notice title="Hone could not read everything from Stripe"><p className="mb-2">{compared.at ? <>The figures are complete up to <FormattedDateTime iso={compared.at} timeZone={REPORT_TIME_ZONE} />.</> : "Subscription money and tax can be missing."}</p>{compare}</Notice> : null}
    </>
  );
}

// Constraint: money in another currency is named beside the figures, never inside them.
export function OtherCurrencies({ book, filters, path }: { book: Book; filters: Filters; path: string }) {
  const others = currenciesOf(book).filter((c) => c !== filters.currency).map((c) => [c, revenueOf(book, filters.period, c).total.net] as const).filter(([, net]) => net.state === "unknown" || (net.state !== "failed" && net.amount !== 0));
  return others.map(([c, net]) => (
    <p key={c} className="mt-3 flex flex-wrap items-center gap-x-3 text-sm text-fg-muted">
      <span>{net.state === "unknown" ? `Hone also has money in ${c} in this period, but how much is not known.` : `Hone also collected ${moneyText(amountOf(net)!)} ${c} in this period.`} It is in no {filters.currency} amount on this page.</span>
      <ArrowLink href={path + filterQuery({ ...filters, currency: c })}>Show {c}</ArrowLink>
    </p>
  ));
}

export function Compared({ book, compare }: { book: Book; compare: ReactNode }) {
  if (book.mode === "sample") return compare ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3"><p>These are made-up studios. They exist only on this test site.</p>{compare}</div> : null;
  if (book.compared.state !== "ok" || !book.compared.at) return null;
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3"><p>Compared with Stripe <FormattedDateTime iso={book.compared.at} timeZone={REPORT_TIME_ZONE} />.</p>{compare}</div>;
}

const known = (figure: Figure, book: Book) => !(notCompared(book) && amountOf(figure) === 0);
export const NOT_CONFIRMED = "Not confirmed with Stripe yet";
export const historyNote = (book: Book) => (book.unread.includes("subscriptions") ? "Could not be read" : NOT_CONFIRMED);
export const StudioCounts = ({ withAccess, all }: { withAccess: number | null; all: number }) => (
  <p className="mt-3 text-[0.8125rem] leading-5 text-fg-muted">
    Studio users counts the people of all {countText(all, "studio")}, also suspended and archived ones. {withAccess === null ? "How many have a subscription or free access is not known yet." : `Overview and Subscriptions count the ${withAccess} with a subscription or free access, without Hone's own.`}
  </p>
);
export const USERS_UNREAD = { note: "Could not be read", tone: "bad" } as const;
export const canDraw = (figure: Figure, book: Book) => amountOf(figure) !== null && known(figure, book);
export const moneyValue = (figure: Figure, book: Book, text: (f: Figure) => string = figureText) => (known(figure, book) ? text(figure) : "Unknown");
export function noteOf(figure: Figure, book: Book, note: string, tone: InkTone = "muted"): { note: string; tone: InkTone } {
  if (figure.state === "failed") return { note: "Could not be read", tone: "bad" };
  if (missingOf(figure) > 0) return { note: `${countText(missingOf(figure), "record")} not complete`, tone: "warn" };
  return known(figure, book) ? { note, tone } : { note: NOT_CONFIRMED, tone: "muted" };
}
export const NotComplete = ({ figure }: { figure: Figure }) => (figure.state === "incomplete" ? <span className="block font-sans text-xs font-normal leading-5 text-warning-fg">Not complete</span> : null);
export const MODE_FACT: Record<Book["mode"], string | null> = { live: null, test: "Stripe test money", sample: null };
