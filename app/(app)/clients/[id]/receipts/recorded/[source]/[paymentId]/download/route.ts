import { loadOwnerRecordedPaymentReceiptView } from "@/lib/billing/owner-recorded-payment-receipt-view";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const refuse = (status: number, message: string) => new Response(message, { status, headers: PRIVATE_HEADERS });

export async function GET(request: Request, { params }: { params: Promise<{ id: string; source: string; paymentId: string }> }) {
  const pageStudioId = new URL(request.url).searchParams.get(PAGE_STUDIO_PARAM);
  let identity: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    identity = await getCurrentPractitionerWithStudio({ pageStudioId });
  } catch (error) {
    if (error instanceof IdentityRefusalError && error.kind === "studio-switched") {
      return refuse(409, "Your studio changed. Reopen this client's receipts to download the PDF.");
    }
    const hint = (error as { digest?: unknown } | null)?.digest;
    if (error instanceof IdentityRefusalError || (typeof hint === "string" && hint.startsWith("NEXT_REDIRECT"))) {
      return refuse(403, "Only studio owners can download this receipt.");
    }
    return refuse(503, "The receipt could not be prepared. Try again.");
  }
  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner") return refuse(403, "Only studio owners can download this receipt.");

  const { id, source, paymentId } = await params;
  if (!isReceiptRouteId(id) || !isReceiptRouteId(paymentId) || (source !== "settlement" && source !== "visit_external_payment")) {
    return refuse(404, "Receipt unavailable.");
  }
  try {
    const result = await loadOwnerRecordedPaymentReceiptView({
      viewer: { role: practitioner.role },
      studioId: studio.id,
      clientId: id.toLowerCase(),
      reference: { source, id: paymentId.toLowerCase() },
    });
    if (!result.ok) {
      if (result.reason === "not_authorized") return refuse(403, "Only studio owners can download this receipt.");
      if (result.reason === "read_failed" || result.reason === "too_many") {
        return refuse(503, "The receipt could not be prepared. Try again.");
      }
      return refuse(404, "Receipt unavailable.");
    }
    const pdf = await renderReceiptPdf(result.document);
    return new Response(new Uint8Array(pdf), {
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${result.document.pdfFileName}"`,
      },
    });
  } catch {
    return refuse(503, "The receipt could not be prepared. Try again.");
  }
}
