import "server-only";

import { after } from "next/server";
import { issueReceipts } from "@/lib/billing/receipt-number-issue";
import type { ReceiptReference } from "@/lib/billing/receipt-number";
import { thrownErrorClass } from "@/lib/logging/error-class";

function logFailed(code: string): void {
  console.error(JSON.stringify({ event: "receipt_freeze_failed", code }));
}

// Constraint: runs after the payment is stored and never fails it; the first opening issues a receipt missed here.
export function freezeReceiptOnceRecorded(studioId: string, reference: ReceiptReference): void {
  try {
    after(() => issueReceipts(studioId, [reference]).then(() => undefined, (error) => logFailed(thrownErrorClass(error))));
  } catch (error) {
    logFailed(thrownErrorClass(error));
  }
}
