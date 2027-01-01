import "server-only";

import {
  buildIssuedReceiptDocument,
  parseIssuedReceipt,
  receiptKey,
  type ReceiptReference,
  type RecordedReceiptMethod,
  type ReceiptSource,
} from "@/lib/billing/issued-receipt";
import type { ReceiptDocument } from "@/lib/billing/receipt-document";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { PERIOD_RECEIPT_PDF_MAX_RECEIPTS } from "@/lib/billing/receipt-period";
import { dbErrorCode } from "@/lib/logging/error-class";
import { getPortalIdentity } from "@/lib/portal/queries";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";

type Refusal = { ok: false; reason: "not_authorized" | "not_found" | "not_viewable" | "read_failed" };
type DocumentsResult = { ok: true; documents: ReceiptDocument[] } | Refusal;
type Scope = { studioId: string; clientId: string };
type IssueArgs = { p_studio_id: string; p_client_id: string; p_sources: ReceiptSource[]; p_payment_ids: string[]; p_livemode: boolean };
type Issue = (args: IssueArgs) => PromiseLike<{ data: unknown; error: unknown }>;

// Constraint: off by default, so this release shows a client nothing new until an operator turns it on.
export function clientRecordedReceiptsEnabled(): boolean {
  return process.env.HONE_CLIENT_RECORDED_RECEIPTS_ENABLED === "true";
}

function readFailed(code: string): Refusal {
  console.error(JSON.stringify({ event: "payment_receipts_issue_failed", code }));
  return { ok: false, reason: "read_failed" };
}

async function issueDocuments(
  issue: Issue,
  scope: Scope,
  references: readonly ReceiptReference[],
): Promise<DocumentsResult> {
  const asked = [...new Map(references.map((reference) => [receiptKey(reference), reference])).entries()];
  if (!asked.length || asked.length > PERIOD_RECEIPT_PDF_MAX_RECEIPTS || !references.every(({ id }) => isReceiptRouteId(id))) {
    return { ok: false, reason: "not_found" };
  }
  const { data, error } = await issue({
    p_studio_id: scope.studioId,
    p_client_id: scope.clientId.toLowerCase(),
    p_sources: asked.map(([, reference]) => reference.source),
    p_payment_ids: asked.map(([, reference]) => reference.id.toLowerCase()),
    p_livemode: inferStripeLivemode(),
  });
  if (error || !Array.isArray(data)) return readFailed(dbErrorCode(error));
  const rows = new Map((data as Array<{ source: ReceiptSource; payment_id: string }>).map((row) => [receiptKey({ source: row.source, id: row.payment_id }), row]));
  const documents: ReceiptDocument[] = [];
  for (const [key] of asked) {
    const row = rows.get(key);
    if (!row) return { ok: false, reason: "not_found" };
    const receipt = parseIssuedReceipt(row);
    const document = receipt && buildIssuedReceiptDocument(receipt);
    if (!document) return { ok: false, reason: "not_viewable" };
    documents.push(document);
  }
  return { ok: true, documents };
}

export async function loadOwnerReceiptDocuments(
  args: Scope & { viewer: { role: string | null }; references: readonly ReceiptReference[] },
): Promise<DocumentsResult> {
  if (args.viewer.role !== "owner" || !isReceiptRouteId(args.studioId) || !isReceiptRouteId(args.clientId)) {
    return { ok: false, reason: "not_authorized" };
  }
  try {
    const db = await createClient();
    return await issueDocuments((command) => db.rpc("issue_payment_receipts", command), args, args.references);
  } catch (error) {
    return readFailed(dbErrorCode(error));
  }
}

// Security: the studio and client come only from the portal session, and SQL returns only that client's payments.
export async function loadPortalReceiptDocument(reference: ReceiptReference): Promise<DocumentsResult> {
  const auth = await requirePortalSessionForAction("Sign in again to view your receipt.");
  if (!auth.ok || !(await getPortalIdentity(auth.session.studioId, auth.session.clientId))) return { ok: false, reason: "not_authorized" };
  if (reference.source !== "charge_attempt" && !clientRecordedReceiptsEnabled()) return { ok: false, reason: "not_found" };
  return issueDocuments((command) => createAdminClient().rpc("issue_client_payment_receipts", command), auth.session, [reference]);
}

type ListedReceipt = { source: ReceiptSource; payment_id: string; method: RecordedReceiptMethod | "card"; amount_cents: number; currency: string; paid_at: string };

export async function listPortalReceipts({ studioId, clientId }: Scope): Promise<ListedReceipt[]> {
  const { data, error } = await createAdminClient().rpc("list_client_payment_receipts", {
    p_studio_id: studioId, p_client_id: clientId, p_livemode: inferStripeLivemode(), p_include_recorded: clientRecordedReceiptsEnabled(),
  });
  if (error) throw error;
  return data as ListedReceipt[];
}
