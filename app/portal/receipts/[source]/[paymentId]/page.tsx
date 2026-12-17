import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ReceiptDocumentView } from "@/components/payment/receipt-document-view";
import { loadPortalReceipt } from "@/lib/portal/receipts";
import { requirePortalSessionForAction } from "@/lib/portal/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Receipt", robots: { index: false } };

export default async function PortalReceiptPage({ params }: { params: Promise<{ source: string; paymentId: string }> }) {
  const access = await requirePortalSessionForAction("Please sign in to your portal.");
  if (!access.ok) redirect("/portal/login");
  const { source, paymentId } = await params;
  const result = await loadPortalReceipt(access.session, source, paymentId);
  if (!result.ok) {
    if (result.reason === "read_failed") throw new Error("portal receipt read failed");
    notFound();
  }
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <ReceiptDocumentView
        doc={result.document}
        backHref="/portal/receipts"
        backLabel="Back to your receipts"
        downloadHref={`/portal/receipts/${source}/${paymentId}/download`}
      />
    </main>
  );
}
