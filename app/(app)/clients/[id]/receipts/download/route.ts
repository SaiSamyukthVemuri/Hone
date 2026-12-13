import { loadPaymentReceiptView } from "@/lib/billing/payment-receipt-view";
import { renderReceiptCollectionPdf } from "@/lib/billing/receipt-pdf";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const refuse = (status: number, message: string) => new Response(message, { status, headers: PRIVATE_HEADERS });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) return refuse(403, "Open the client's receipts in Hone.");

  let identity: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    identity = await getCurrentPractitionerWithStudio({ pageStudioId: url.searchParams.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    if (error instanceof IdentityRefusalError && error.kind === "studio-switched") {
      return refuse(409, "Your studio changed. Reopen this client's receipts to download the PDF.");
    }
    const hint = (error as { digest?: unknown } | null)?.digest;
    if (error instanceof IdentityRefusalError || (typeof hint === "string" && hint.startsWith("NEXT_REDIRECT"))) {
      return refuse(403, "Only studio owners can download these receipts.");
    }
    return refuse(503, "The receipts could not be prepared. Try again.");
  }
  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner") return refuse(403, "Only studio owners can download these receipts.");

  const { id } = await params;
  if (!isReceiptRouteId(id)) return refuse(404, "Receipts unavailable.");
  if (request.headers.get("content-type") !== "application/x-www-form-urlencoded") {
    return refuse(400, "Select the receipts to download in Hone.");
  }
  let selection: FormDataEntryValue[];
  try {
    selection = (await request.formData()).getAll("attempt");
  } catch {
    return refuse(400, "Select the receipts to download in Hone.");
  }
  if (!selection.length || selection.length > 10 || !selection.every(isReceiptRouteId)) {
    return refuse(400, "Select one to ten receipts to download.");
  }
  const attemptIds = [...new Set(selection.map((attempt) => attempt.toLowerCase()))];
  try {
    const receipts = [];
    for (const attemptId of attemptIds) {
      const result = await loadPaymentReceiptView({ viewer: { role: practitioner.role }, studioId: studio.id, clientId: id, attemptId });
      if (!result.ok) return refuse(404, "One or more selected receipts are unavailable.");
      receipts.push(result.document);
    }
    const pdf = await renderReceiptCollectionPdf(receipts);
    return new Response(new Uint8Array(pdf), {
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="selected-payment-receipts.pdf"',
      },
    });
  } catch {
    return refuse(503, "The receipts could not be prepared. Try again.");
  }
}
