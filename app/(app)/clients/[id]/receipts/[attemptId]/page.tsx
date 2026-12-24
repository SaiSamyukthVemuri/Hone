import { notFound } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { loadPaymentReceiptView } from "@/lib/billing/payment-receipt-view";
import { isReceiptRouteId, receiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { ReceiptDocumentView } from "@/components/payment/receipt-document-view";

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
    includeRefunds: true,
  });
  if (!result.ok) notFound();

  const sessionId = typeof query.session === "string" && isReceiptRouteId(query.session) ? query.session : null;
  const backHref = sessionId ? `/clients/${id}/sessions/${sessionId}` : `/clients/${id}`;

  return <ReceiptDocumentView doc={result.document} backHref={backHref} backLabel={sessionId ? "Back to visit" : "Back to client"} downloadHref={receiptDownloadHref(id, attemptId, studio.id)} />;
}
