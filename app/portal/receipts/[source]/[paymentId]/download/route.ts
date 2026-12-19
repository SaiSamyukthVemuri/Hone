import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { loadPortalReceipt } from "@/lib/portal/receipts";
import { getPortalIdentity } from "@/lib/portal/queries";
import { getCurrentPortalSession } from "@/lib/portal/session";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const refuse = (status: number, message: string) => new Response(message, { status, headers: PRIVATE_HEADERS });

export async function GET(_request: Request, { params }: { params: Promise<{ source: string; paymentId: string }> }) {
  const session = await getCurrentPortalSession();
  if (!session) return refuse(401, "Please sign in to your portal.");
  if (!(await getPortalIdentity(session.studioId, session.clientId))) return refuse(404, "Receipt unavailable.");
  const { source, paymentId } = await params;
  try {
    const result = await loadPortalReceipt(session, source, paymentId);
    if (!result.ok) return result.reason === "read_failed" ? refuse(503, "The receipt could not be prepared. Try again.") : refuse(404, "Receipt unavailable.");
    const pdf = await renderReceiptPdf(result.document);
    return new Response(new Uint8Array(pdf), {
      headers: { ...PRIVATE_HEADERS, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${result.document.pdfFileName}"` },
    });
  } catch {
    return refuse(503, "The receipt could not be prepared. Try again.");
  }
}
