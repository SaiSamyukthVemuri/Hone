// HON-140. A card payment's receipt, viewed inside Hone. Viewing sends NOTHING:
// no email, no claim, no write. Send receipt stays the separate, deliberate
// action on the payment card.
//
// Owner-only, like the payment card it is opened from (HON-44, Sam decision
// 12). A non-owner gets the refusal line and the loader is never called; the
// loader also refuses any non-owner before its first read.
//
// The page renders the SAME canonical document the emailed receipt and its PDF
// are built from (lib/billing/receipt-document.ts), in the PDF's order. It adds
// no words of its own to the receipt: only page chrome (Back, Print) sits
// outside the receipt card.

import { notFound } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { loadPaymentReceiptView } from "@/lib/billing/payment-receipt-view";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { PendingLink } from "@/components/pending-link";
import { PrintButton } from "@/app/(app)/clients/[id]/clinical-notes/print/print-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Receipt" };

export default async function PaymentReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; attemptId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, attemptId } = await params;
  const query = (await searchParams) ?? {};
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg-muted">
        Only studio owners can view payment receipts.
      </section>
    );
  }
  if (!isReceiptRouteId(id) || !isReceiptRouteId(attemptId)) notFound();

  const result = await loadPaymentReceiptView({
    viewer: { role: practitioner.role },
    studioId: studio.id,
    clientId: id,
    attemptId,
  });
  if (!result.ok) notFound();
  const doc = result.document;

  const sessionId = typeof query.session === "string" && isReceiptRouteId(query.session) ? query.session : null;
  const backHref = sessionId ? `/clients/${id}/sessions/${sessionId}` : `/clients/${id}`;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <PendingLink
          href={backHref}
          className="inline-flex min-h-[44px] items-center rounded-md px-1 text-sm font-medium text-fg-muted underline-offset-4 hover:underline"
        >
          {sessionId ? "Back to visit" : "Back to client"}
        </PendingLink>
        <PrintButton />
      </div>

      <article
        aria-label="Payment receipt"
        data-testid="payment-receipt"
        className="rounded-lg border border-line bg-surface p-6 text-neutral-900 shadow-sm sm:p-8 print:border-0 print:p-0 print:shadow-none"
      >
        <p className="font-serif text-2xl font-bold leading-tight break-words">{doc.studioDisplayName}</p>
        <h1 className="mt-1 text-sm font-semibold text-neutral-600">{doc.pdfHeading}</h1>

        <p className="mt-6 text-base">{doc.greeting}</p>
        <p className="mt-2 text-sm text-neutral-600">{doc.lead}</p>

        <dl className="mt-6 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm" data-testid="payment-receipt-rows">
          {doc.detailRows.map((row) => (
            <div key={row.label} className="contents">
              <dt className="font-semibold">{row.label}:</dt>
              <dd className={row.monospace ? "break-all font-mono" : "break-words"}>{row.value}</dd>
            </div>
          ))}
        </dl>

        {doc.contact && <p className="mt-6 text-sm break-words">{doc.contact.line}</p>}
        <p className="mt-4 text-xs text-neutral-600">{doc.taxDisclaimer}</p>
        <p className="mt-2 text-xs text-neutral-600">{doc.supportLine}</p>
        {doc.platformNote && <p className="mt-3 text-xs text-neutral-500">{doc.platformNote}</p>}
        <p className="mt-6 text-xs text-neutral-500">{doc.pdfFooter}</p>
      </article>
    </div>
  );
}
