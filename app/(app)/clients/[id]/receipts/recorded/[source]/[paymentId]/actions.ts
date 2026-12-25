"use server";

import { sendRecordedPaymentReceipt, type RecordedReceiptEmailResult } from "@/lib/billing/recorded-receipt-email";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export type ReceiptEmailState = { result: RecordedReceiptEmailResult | null };

export async function emailRecordedPaymentReceipt(_previous: ReceiptEmailState, form: FormData): Promise<ReceiptEmailState> {
  const clientId = form.get("client_id");
  const source = form.get("source");
  const paymentId = form.get("payment_id");
  const pageStudioId = form.get(PAGE_STUDIO_PARAM);
  if (!isReceiptRouteId(clientId) || !isReceiptRouteId(paymentId) || (source !== "settlement" && source !== "visit_external_payment")) {
    return { result: "unavailable" };
  }
  let identity: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    identity = await getCurrentPractitionerWithStudio({ pageStudioId: typeof pageStudioId === "string" ? pageStudioId : null });
  } catch {
    return { result: "not_authorized" };
  }
  const result = await sendRecordedPaymentReceipt({
    viewer: { role: identity.practitioner.role },
    studioId: identity.studio.id,
    clientId: clientId.toLowerCase(),
    reference: { source, id: paymentId.toLowerCase() },
  });
  return { result };
}
