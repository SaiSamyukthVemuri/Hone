import "server-only";

import { loadOwnerRecordedPaymentReceiptView } from "@/lib/billing/owner-recorded-payment-receipt-view";
import { renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import type { RecordedPaymentReference } from "@/lib/billing/recorded-payment-receipt";
import { withoutTreatmentRows } from "@/lib/billing/receipt-number";
import { clientRecordedReceiptsEnabled } from "@/lib/billing/recorded-receipts-gate";
import { sendEmailSafely } from "@/lib/email/send-appointment";
import { resolveReplyTo } from "@/lib/email/studio-identity";
import { renderReceiptEmail } from "@/lib/email/templates/payment-receipt";
import { dbErrorCode } from "@/lib/logging/error-class";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { createClient } from "@/lib/supabase/server";

export type RecordedReceiptEmailResult =
  | "sent" | "already_sent" | "in_flight" | "switched_off" | "no_email" | "unavailable" | "failed" | "not_sent_held" | "not_authorized";

const ALERT_ROUTE = "lib/billing/recorded-receipt-email:sendRecordedPaymentReceipt";
const FAILURE_SLUG = /^[a-z][a-z0-9_]{1,63}$/;

export async function sendRecordedPaymentReceipt(args: {
  viewer: { role: string | null };
  studioId: string;
  clientId: string;
  reference: RecordedPaymentReference;
}): Promise<RecordedReceiptEmailResult> {
  if (args.viewer.role !== "owner") return "not_authorized";
  if (!clientRecordedReceiptsEnabled()) return "switched_off";

  const view = await loadOwnerRecordedPaymentReceiptView(args);
  if (!view.ok) return view.reason === "not_authorized" ? "not_authorized" : "unavailable";
  const document = withoutTreatmentRows(view.document);

  const supabase = await createClient();
  const { data: client, error: clientError } = await supabase.from("clients").select("email")
    .eq("studio_id", args.studioId).eq("id", args.clientId).maybeSingle();
  if (clientError) return "unavailable";
  const to = (client?.email as string | null | undefined)?.trim();
  if (!to) return "no_email";

  const scope = { p_studio_id: args.studioId, p_source: args.reference.source, p_payment_id: args.reference.id };
  const { data: claim, error: claimError } = await supabase.rpc("claim_payment_receipt_send", scope);
  if (claimError) {
    console.error(JSON.stringify({ event: "recorded_receipt_claim_failed", code: dbErrorCode(claimError) }));
    return "unavailable";
  }
  if (claim === "already_sent" || claim === "in_flight") return claim;
  if (claim !== "claimed") return "unavailable";

  // Constraint: "not_sending" means the held claim was not this one's to settle, so it counts as unsettled.
  const settle = async (outcome: "sent" | "failed" | "released", failureCode: string | null = null): Promise<boolean> => {
    const { data, error } = await supabase.rpc("settle_payment_receipt_send", { ...scope, p_outcome: outcome, p_failure_code: failureCode });
    if (!error && data === "settled") return true;
    const code = error ? dbErrorCode(error) : "not_sending";
    console.error(JSON.stringify({ event: "recorded_receipt_settle_failed", outcome, code }));
    await recordOpsAlert({
      severity: "critical",
      event: "recorded_receipt_settle_failed",
      message: outcome === "sent"
        ? "A recorded receipt was emailed, but Hone could not record it as sent. The send claim is held so no second copy goes out. Mark it sent."
        : "A recorded receipt was not sent, and Hone could not release its send claim. The studio cannot retry until the claim is cleared.",
      studioId: args.studioId,
      clientId: args.clientId,
      route: ALERT_ROUTE,
      safeDetails: { source: args.reference.source, payment_id: args.reference.id, outcome, code: code ?? "unknown" },
    }).catch(() => undefined);
    return false;
  };

  let pdf: Uint8Array;
  try {
    pdf = await renderReceiptPdf(document);
  } catch {
    return (await settle("released")) ? "failed" : "not_sent_held";
  }
  const { subject, html, text } = renderReceiptEmail(document);
  const sent = await sendEmailSafely({
    studioIdentity: { displayName: document.studioDisplayName, replyTo: resolveReplyTo(document.contact?.email ?? null) },
    to,
    subject,
    html,
    text,
    attachments: [{ filename: document.pdfFileName, content: Buffer.from(pdf) }],
  });
  if (sent.ok) {
    await settle("sent");
    return "sent";
  }
  // Constraint: a retryable failure (timeout, 5xx, no response) may have delivered, so the claim stays held.
  if (sent.retryable || sent.error === "timeout" || sent.error === "unknown") {
    await recordOpsAlert({
      severity: "critical",
      event: "recorded_receipt_send_ambiguous_claim_held",
      message: "Recorded receipt delivery is unknown; the send claim is held so no second copy goes out. Reconcile with the email provider.",
      studioId: args.studioId,
      clientId: args.clientId,
      route: ALERT_ROUTE,
      safeDetails: { source: args.reference.source, payment_id: args.reference.id, error: sent.error },
    }).catch(() => undefined);
    return "in_flight";
  }
  return (await settle("failed", FAILURE_SLUG.test(sent.error) ? sent.error : "send_failed")) ? "failed" : "not_sent_held";
}
