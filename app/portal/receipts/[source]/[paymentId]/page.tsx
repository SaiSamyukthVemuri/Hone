import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ReceiptDocumentView } from "@/components/payment/receipt-document-view";
import { loadPortalPaymentReceipt, portalReceiptDownloadHref } from "@/lib/portal/receipts";
import type { ReceiptSource } from "@/lib/billing/receipt-number";
import { requirePortalSessionForAction } from "@/lib/portal/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Receipt", robots: { index: false } };

export default async function PortalReceiptPage({ params }: { params: Promise<{ source: string; paymentId: string }> }) {
  const access = await requirePortalSessionForAction("Please sign in to your portal.");
  if (!access.ok) redirect("/portal/login");
  const { source, paymentId } = await params;
  const result = await loadPortalPaymentReceipt(access.session, source, paymentId);
  if (!result.ok) notFound();
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <ReceiptDocumentView
        doc={result.document}
        backHref="/portal?view=payments"
        backLabel="Back to your receipts"
        downloadHref={portalReceiptDownloadHref({ source: source as ReceiptSource, id: paymentId })}
      />
    </main>
  );
}
