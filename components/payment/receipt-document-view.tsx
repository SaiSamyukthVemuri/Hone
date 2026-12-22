import { PrintButton } from "@/app/(app)/clients/[id]/clinical-notes/print/print-button";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import type { ReceiptDocument } from "@/lib/billing/receipt-document";

export function ReceiptDocumentView({ doc, backHref, backLabel, downloadHref, actions, ownerNote }: {
  doc: ReceiptDocument;
  backHref: string;
  backLabel: string;
  downloadHref: string;
  actions?: React.ReactNode;
  ownerNote?: string;
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <PendingLink
          href={backHref}
          className="inline-flex min-h-[44px] items-center rounded-md px-1 text-sm font-medium text-fg-muted underline-offset-4 hover:underline"
        >
          {backLabel}
        </PendingLink>
        <div className="flex flex-wrap gap-2">
          {actions}
          <a className={buttonClasses({ variant: "secondary" })} href={downloadHref}>
            Download PDF
          </a>
          <PrintButton />
        </div>
      </div>

      {ownerNote && <p className="text-sm text-fg-muted print:hidden">{ownerNote}</p>}

      <article
        aria-label={doc.pdfHeading}
        data-testid="payment-receipt"
        className="rounded-lg border border-line bg-surface p-6 text-neutral-900 shadow-sm sm:p-8 print:border-0 print:p-0 print:shadow-none"
      >
        <p className="font-serif text-2xl font-bold leading-tight break-words">{doc.studioDisplayName}</p>
        <h1 className="mt-1 text-sm font-semibold text-neutral-600">{doc.pdfHeading}</h1>

        <p className="mt-6 text-base">{doc.greeting}</p>
        <p className="mt-2 text-sm text-neutral-600">{doc.lead}</p>

        <dl className="mt-6 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm" data-testid="payment-receipt-rows">
          {doc.detailRows.map((row, index) => (
            <div key={`${index}:${row.label}`} className="contents">
              <dt className="font-semibold">{row.label}:</dt>
              <dd className={row.monospace ? "break-all font-mono" : "break-words"}>{row.value}</dd>
            </div>
          ))}
        </dl>

        {doc.contact && <p className="mt-6 text-sm break-words">{doc.contact.line}</p>}
        {doc.taxDisclaimer && <p className="mt-4 text-xs text-neutral-600">{doc.taxDisclaimer}</p>}
        {doc.supportLine && <p className="mt-2 text-xs text-neutral-600">{doc.supportLine}</p>}
        {doc.platformNote && <p className="mt-3 text-xs text-neutral-500">{doc.platformNote}</p>}
        <p className="mt-6 text-xs text-neutral-500">{doc.pdfFooter}</p>
      </article>
    </div>
  );
}
