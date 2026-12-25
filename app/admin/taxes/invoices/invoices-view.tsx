import Link from "next/link";
import { AdminHeader, NUM, SectionHead, Tag } from "@/components/admin/kit";
import { NOT_CONFIRMED } from "@/components/admin/book-state";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { moneyText } from "@/lib/admin/business/format";
import { dayOf, shortDay } from "@/lib/admin/business/period";
import { INVOICE_OUTCOMES, isOpen, openInvoices, type TaxInvoice } from "@/lib/admin/business/tax-reviews";
import { stripePage } from "@/lib/admin/stripe-page";
import { InvoiceReviewForm } from "../review-forms";

export function InvoicesView({ invoices, sample, known, live }: { invoices: TaxInvoice[] | null; sample: boolean; known: boolean; live: boolean }) {
  const open = invoices && openInvoices(invoices);
  const done = invoices?.filter((i) => !isOpen(i)) ?? [];
  const row = (i: TaxInvoice) => (
    <li key={i.invoice} className="grid gap-3 border-b border-line py-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[0.9375rem]">
        {i.studioId && !sample ? <Link href={"/admin/studios/" + i.studioId} className={cx("rounded-sm text-base font-bold hover:underline", FOCUS_RING)}>{i.studio}</Link> : <span className="text-base font-bold">{i.studio}</span>}
        <span className="text-fg-muted">Paid {shortDay(dayOf(i.paidAt))}, {dayOf(i.paidAt).slice(0, 4)}</span>
        <span className={NUM}>{moneyText(i.totalCents, { exact: true })} {i.currency}</span>
        {i.review ? <Tag tone={i.review.outcome === "needs_correction" ? "warning" : "success"}>{INVOICE_OUTCOMES[i.review.outcome]}</Tag> : null}
        {sample ? <span className="admin-mono text-xs text-fg-muted">{i.invoice}</span> : <a href={stripePage(live, "invoices", i.invoice)} target="_blank" rel="noreferrer" className={cx("rounded-sm text-sm font-bold text-success-fg hover:underline", FOCUS_RING)}>Open in Stripe</a>}
      </div>
      <InvoiceReviewForm invoice={i.invoice} studio={i.studio} review={i.review} />
    </li>
  );
  return (
    <>
      <Link href="/admin/taxes" className={cx("inline-flex min-h-[44px] items-center rounded-sm text-sm text-fg-muted hover:text-fg sm:min-h-8", FOCUS_RING)}>← Taxes</Link>
      <AdminHeader title="Invoices to review" facts={["Paid while tax was off"]} />
      <p className="mt-4 max-w-[65ch] text-[0.9375rem] leading-relaxed text-fg-muted">Ask your accountant whether tax was owed on each one. What you save here is a record for you. It changes no invoice, charges nobody and sends nothing. Make a correction in Stripe.</p>
      <section className="mt-6">
        <SectionHead title="Open" action={open && (known || open.length > 0) ? <span className="text-sm text-fg-muted">{open.length}</span> : null} />
        {!open ? <p role="alert" className="py-5 text-[0.9375rem] text-danger-fg">The invoices could not be read. Reload the page to try again.</p> : open.length === 0 ? <p className="py-5 text-[0.9375rem] text-fg-muted">{known ? "Nothing to review." : `Unknown. ${NOT_CONFIRMED}.`}</p> : <ul>{open.map(row)}</ul>}
      </section>
      {done.length > 0 ? <section className="mt-8"><SectionHead title="Reviewed" action={<span className="text-sm text-fg-muted">{done.length}</span>} /><ul>{done.map(row)}</ul></section> : null}
    </>
  );
}
