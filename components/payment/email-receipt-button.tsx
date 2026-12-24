"use client";

import { useActionState } from "react";
import { emailRecordedPaymentReceipt, type ReceiptEmailState } from "@/app/(app)/clients/[id]/receipts/recorded/[source]/[paymentId]/actions";
import { buttonClasses } from "@/components/ui/button";
import type { RecordedReceiptEmailResult } from "@/lib/billing/recorded-receipt-email";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

const MESSAGE: Record<RecordedReceiptEmailResult, string> = {
  sent: "Receipt emailed to the client.",
  already_sent: "This receipt was already emailed.",
  in_flight: "This receipt is being sent. Check again shortly.",
  switched_off: "Emailing this receipt is not switched on yet. Download the PDF instead.",
  no_email: "The client has no email address.",
  unavailable: "The receipt could not be emailed. Try again.",
  failed: "The email could not be sent. Try again.",
  not_sent_held: "The receipt was not sent, and it cannot be sent again until Hone support clears it. Download the PDF instead.",
  not_authorized: "Only studio owners can email receipts.",
};

export function EmailReceiptButton({ clientId, source, paymentId, studioId }: {
  clientId: string;
  source: "settlement" | "visit_external_payment";
  paymentId: string;
  studioId: string;
}) {
  const [state, action, pending] = useActionState<ReceiptEmailState, FormData>(emailRecordedPaymentReceipt, { result: null });
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="client_id" value={clientId} />
      <input type="hidden" name="source" value={source} />
      <input type="hidden" name="payment_id" value={paymentId} />
      <input type="hidden" name={PAGE_STUDIO_PARAM} value={studioId} />
      <button type="submit" disabled={pending || state.result === "sent"} className={buttonClasses({ variant: "secondary" })}>
        {pending ? "Sending…" : "Email receipt"}
      </button>
      {state.result && <p role="status" data-testid="receipt-email-status" className="basis-full text-sm text-fg-muted">{MESSAGE[state.result]}</p>}
    </form>
  );
}
