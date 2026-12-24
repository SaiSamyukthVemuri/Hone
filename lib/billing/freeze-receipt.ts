import "server-only";

import { after } from "next/server";
import { issueReceipts } from "@/lib/billing/receipt-number-issue";
import type { ReceiptReference } from "@/lib/billing/receipt-number";
import { thrownErrorClass } from "@/lib/logging/error-class";

function logFailed(error: unknown): void {
  console.error(JSON.stringify({ event: "receipt_freeze_failed", code: thrownErrorClass(error) }));
}

// Constraint: runs after the payment is stored and never fails it; a receipt missed here is issued when first opened.
export function freezeReceiptOnceRecorded(studioId: string, reference: ReceiptReference): void {
  try {
    after(() => issueReceipts(studioId, [reference]).then(() => undefined, logFailed));
  } catch (error) {
    logFailed(error);
  }
}
