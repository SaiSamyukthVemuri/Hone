import { notFound } from "next/navigation";
import { EmailReceiptButton } from "@/components/payment/email-receipt-button";
import { ReceiptDocumentView } from "@/components/payment/receipt-document-view";
import { loadOwnerRecordedPaymentReceiptView } from "@/lib/billing/owner-recorded-payment-receipt-view";
import { isReceiptRouteId, recordedPaymentReceiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";
export const metadata = { title: "Receipt" };

export default async function RecordedPaymentReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; source: string; paymentId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, source, paymentId } = await params;
  const query = (await searchParams) ?? {};
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <section className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg-muted">
        Only studio owners can view payment receipts.
      </section>
    );
  }
  if (!isReceiptRouteId(id) || !isReceiptRouteId(paymentId) || (source !== "settlement" && source !== "visit_external_payment")) notFound();

  const clientId = id.toLowerCase();
  const reference = { source, id: paymentId.toLowerCase() } as const;
  const result = await loadOwnerRecordedPaymentReceiptView({ viewer: { role: practitioner.role }, studioId: studio.id, clientId, reference });
  if (!result.ok) notFound();

  const sessionId = typeof query.session === "string" && isReceiptRouteId(query.session) ? query.session : null;
  return (
    <ReceiptDocumentView
      doc={result.document}
      backHref={sessionId ? `/clients/${clientId}/sessions/${sessionId}` : `/clients/${clientId}`}
      backLabel={sessionId ? "Back to visit" : "Back to client"}
      downloadHref={recordedPaymentReceiptDownloadHref(clientId, reference, studio.id)}
      ownerNote="Recorded by your studio. Hone did not process a card payment for it."
      actions={<EmailReceiptButton clientId={clientId} source={reference.source} paymentId={reference.id} studioId={studio.id} />}
    />
  );
}
