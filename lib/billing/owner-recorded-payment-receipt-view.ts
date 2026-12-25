import "server-only";

import { loadOwnerRecordedPaymentReceipt } from "@/lib/billing/owner-recorded-payment-receipts";
import type { RecordedPaymentIdentity } from "@/lib/billing/recorded-payment-receipt";
import { receiptReferenceKey } from "@/lib/billing/receipt-number";
import { issueReceipts } from "@/lib/billing/receipt-number-issue";
import { buildIssuedRecordedReceipt } from "@/lib/billing/receipt-snapshot";
import { clientCommunicationName, clientLegalName } from "@/lib/clients/identity";
import { readLegalIdentity } from "@/lib/clients/legal-identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

type IdentityResult =
  | { ok: true; identity: RecordedPaymentIdentity }
  | { ok: false; reason: "not_found" | "read_failed" };

function identityReadFailed(code: string): IdentityResult {
  console.error(JSON.stringify({ event: "recorded_payment_receipt_identity_read_failed", code }));
  return { ok: false, reason: "read_failed" };
}

export async function readRecordedPaymentReceiptIdentity(studioId: string, clientId: string): Promise<IdentityResult> {
  try {
    const supabase = await createClient();
    const [client, studio, legal] = await Promise.all([
      readWithPreferredName((includePreferred) => supabase.from("clients")
        .select(`name, ${preferredNameColumn(includePreferred)}id`)
        .eq("studio_id", studioId).eq("id", clientId).maybeSingle()),
      supabase.from("studios").select("name, owner_email, postcare_contact_email, timezone").eq("id", studioId).maybeSingle(),
      readLegalIdentity(supabase, clientId),
    ]);
    if (client.error || studio.error) return identityReadFailed(dbErrorCode(client.error ?? studio.error));
    if (!client.data || !studio.data) return { ok: false, reason: "not_found" };
    const clientFields = client.data as unknown as { name: string; preferred_name?: string | null };
    return {
      ok: true,
      identity: {
        studioName: studio.data.name,
        studioContactEmail: studioClientContactEmail(studio.data),
        clientName: clientCommunicationName(clientFields),
        documentClientName: legal.ok && legal.value ? clientLegalName(legal.value) : null,
        timezone: studio.data.timezone,
      },
    };
  } catch (error) {
    return identityReadFailed(dbErrorCode(error));
  }
}

export async function loadOwnerRecordedPaymentReceiptView(args: Parameters<typeof loadOwnerRecordedPaymentReceipt>[0]) {
  const result = await loadOwnerRecordedPaymentReceipt(args);
  if (!result.ok && result.reason !== "not_found") return result;
  const issued = (await issueReceipts(args.studioId, [args.reference]))?.get(receiptReferenceKey(args.reference));
  if (!issued) return result.ok ? ({ ok: false, reason: "read_failed" } as const) : result;
  // Security: a corrected or voided payment is shown only from its own client's issued receipt.
  if (!result.ok && issued.snapshot?.clientId !== args.clientId) return result;
  const identity = await readRecordedPaymentReceiptIdentity(args.studioId, args.clientId);
  if (!identity.ok) return identity;
  const document = buildIssuedRecordedReceipt(args.reference, issued, result.ok ? result.payment : null, identity.identity);
  if (!document) return { ok: false, reason: "read_failed" } as const;
  return { ok: true, document } as const;
}
