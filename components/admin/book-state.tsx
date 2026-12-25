import type { ReactNode } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import type { Book, Figure } from "@/lib/admin/business/definitions";
import { countText, figureText } from "@/lib/admin/business/format";
import { REPORT_TIME_ZONE } from "@/lib/admin/business/period";
import { Notice, type InkTone } from "./kit";

const NAMES: Record<string, string> = { money: "Hone's money", subscriptions: "the history of subscriptions", people: "the people in studios", "renewal dates": "the renewal dates" };

export function BookState({ book, sampleMissing, compare, loadSample }: { book: Book; sampleMissing: boolean; compare: ReactNode; loadSample: ReactNode }) {
  const { compared, unread } = book;
  return (
    <>
      {sampleMissing ? <Notice tone="info" title="The sample data is not loaded"><p className="mb-2">These are the real records of this test site.</p>{loadSample}</Notice> : null}
      {unread.length > 0 ? <Notice tone="danger" title={`Could not read: ${unread.map((name) => NAMES[name] ?? name).join(", ")}`}>These figures show as unknown, never as zero. Reload the page to try again.</Notice> : null}
      {compared.state === "never" ? <Notice title="Hone has not compared its record with Stripe yet"><p className="mb-2">Subscription money and tax can be missing until then.</p>{compare}</Notice>
        : compared.state === "failed" ? <Notice title="Hone could not read everything from Stripe"><p className="mb-2">{compared.at ? <>The figures are complete up to <FormattedDateTime iso={compared.at} timeZone={REPORT_TIME_ZONE} />.</> : "Subscription money and tax can be missing."}</p>{compare}</Notice> : null}
    </>
  );
}

export function Compared({ book, compare }: { book: Book; compare: ReactNode }) {
  if (book.mode === "sample") return compare ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3"><p>These are made-up studios. They exist only on this test site.</p>{compare}</div> : null;
  if (book.compared.state !== "ok" || !book.compared.at) return null;
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3"><p>Compared with Stripe <FormattedDateTime iso={book.compared.at} timeZone={REPORT_TIME_ZONE} />.</p>{compare}</div>;
}

const known = (figure: Figure, book: Book) => !((book.compared.state === "never" || book.compared.state === "failed") && figure.state !== "failed" && figure.amount === 0);
export const canDraw = (figure: Figure, book: Book) => figure.state !== "failed" && known(figure, book);
export const moneyValue = (figure: Figure, book: Book, text: (f: Figure) => string = figureText) => (known(figure, book) ? text(figure) : "Unknown");
export function noteOf(figure: Figure, note: string, tone: InkTone = "muted"): { note: string; tone: InkTone } {
  if (figure.state === "failed") return { note: "Could not be read", tone: "bad" };
  if (figure.state === "incomplete") return { note: `${countText(figure.missing, "record")} not complete`, tone: "warn" };
  return { note, tone };
}
export const MODE_FACT: Record<Book["mode"], string | null> = { live: null, test: "Stripe test money", sample: null };
