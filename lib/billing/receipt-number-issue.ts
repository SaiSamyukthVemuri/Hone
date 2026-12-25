import "server-only";

import { formatReceiptNumber, receiptReferenceKey, type ReceiptReference } from "@/lib/billing/receipt-number";
import { namesBalance, parseIssuedRefunds, parseReceiptSnapshot, type IssuedReceipt, type ReceiptState } from "@/lib/billing/receipt-snapshot";
import { visitCopay } from "@/lib/insurance/visit-copay";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";

type IssueRow = { result: string; receipt_number: number | null; snapshot: unknown; current_state: string | null; refunds: unknown };
type Issuer = (reference: ReceiptReference) => PromiseLike<{ data: unknown; error: unknown }>;
const STATES = new Set<ReceiptState>(["current", "voided", "superseded"]);

async function issueAll(studioId: string, issuer: Issuer, references: readonly ReceiptReference[]): Promise<Map<string, IssuedReceipt> | null> {
  const issued = new Map<string, IssuedReceipt>();
  try {
    for (const reference of references) {
      const key = receiptReferenceKey(reference);
      if (issued.has(key)) continue;
      const { data, error } = await issuer({ source: reference.source, id: reference.id.toLowerCase() });
      const row = (data as IssueRow[] | null)?.[0];
      const snapshot = parseReceiptSnapshot(row?.snapshot);
      const refunds = snapshot ? parseIssuedRefunds(row?.refunds, snapshot.currency) : null;
      if (error || !row || !refunds || (row.result !== "issued" && row.result !== "existing")
        || !Number.isSafeInteger(row.receipt_number) || (row.receipt_number ?? 0) < 1 || !snapshot
        || !STATES.has(row.current_state as ReceiptState)) {
        console.error(JSON.stringify({ event: "receipt_number_issue_failed", code: dbErrorCode(error), result: row?.result ?? null }));
        return null;
      }
      // Constraint: a balance on an insured visit holds the insurer's part; unreadable counts as insured.
      if (snapshot.appointmentId && namesBalance(snapshot) && (await visitCopay(studioId, snapshot.appointmentId))) snapshot.insured = true;
      issued.set(key, { number: formatReceiptNumber(row.receipt_number!), snapshot, state: row.current_state as ReceiptState, refunds: refunds! });
    }
    return issued;
  } catch (error) {
    console.error(JSON.stringify({ event: "receipt_number_issue_failed", code: dbErrorCode(error) }));
    return null;
  }
}

// Constraint: issuing is idempotent per payment, so a repeat view, download or send shows the same frozen receipt.
export async function issueReceipts(studioId: string, references: readonly ReceiptReference[]): Promise<Map<string, IssuedReceipt> | null> {
  const supabase = await createClient();
  return issueAll(studioId, (ref) => supabase.rpc("issue_payment_receipt", { p_studio_id: studioId, p_source: ref.source, p_payment_id: ref.id }), references);
}

// Security: call only after the portal ownership check; SQL re-checks the payment belongs to this client.
export async function issueClientReceipts(studioId: string, clientId: string, references: readonly ReceiptReference[]) {
  const admin = createAdminClient();
  return issueAll(studioId, (ref) => admin.rpc("issue_client_payment_receipt", {
    p_studio_id: studioId, p_client_id: clientId, p_source: ref.source, p_payment_id: ref.id,
  }), references);
}
