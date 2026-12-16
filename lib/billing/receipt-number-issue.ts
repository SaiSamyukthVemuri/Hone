import "server-only";

import { formatReceiptNumber, receiptReferenceKey, type ReceiptReference } from "@/lib/billing/receipt-number";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

type IssueRow = { result: string; receipt_number: number | null };

// Constraint: issuing is idempotent per payment, so a repeat view or download always shows the same number.
export async function issueReceiptNumbers(studioId: string, references: readonly ReceiptReference[]): Promise<Map<string, string> | null> {
  const numbers = new Map<string, string>();
  try {
    const supabase = await createClient();
    for (const reference of references) {
      const key = receiptReferenceKey(reference);
      if (numbers.has(key)) continue;
      const { data, error } = await supabase.rpc("issue_payment_receipt", {
        p_studio_id: studioId, p_source: reference.source, p_payment_id: reference.id.toLowerCase(),
      });
      const row = (data as IssueRow[] | null)?.[0];
      if (error || !row || (row.result !== "issued" && row.result !== "existing")
        || !Number.isSafeInteger(row.receipt_number) || (row.receipt_number ?? 0) < 1) {
        console.error(JSON.stringify({ event: "receipt_number_issue_failed", code: dbErrorCode(error), result: row?.result ?? null }));
        return null;
      }
      numbers.set(key, formatReceiptNumber(row.receipt_number!));
    }
    return numbers;
  } catch (error) {
    console.error(JSON.stringify({ event: "receipt_number_issue_failed", code: dbErrorCode(error) }));
    return null;
  }
}
