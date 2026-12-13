import "server-only";

import { createClient } from "@/lib/supabase/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";

const RECEIPT_LIMIT = 10;

type ReceiptListRow = {
  id: string;
  charge_reason: string | null;
  amount_cents: number;
  currency: string;
  charged_at: string;
};

export async function loadOwnerCardReceipts({ viewer, studioId, clientId }: {
  viewer: { role: string | null };
  studioId: string;
  clientId: string;
}): Promise<ReceiptListRow[] | null> {
  if (viewer.role !== "owner" || !isReceiptRouteId(studioId) || !isReceiptRouteId(clientId)) return null;

  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("payment_charge_attempts")
      .select("id, charge_reason, amount_cents, currency, charged_at")
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .eq("status", "succeeded")
      .eq("stripe_livemode", inferStripeLivemode())
      .not("stripe_payment_intent_id", "is", null)
      .neq("stripe_payment_intent_id", "")
      .not("charged_at", "is", null)
      .order("charged_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(RECEIPT_LIMIT);
    if (!error) return data ?? [];
    console.error(JSON.stringify({ event: "owner_card_receipts_read_failed", code: dbErrorCode(error) }));
  } catch (error) {
    console.error(JSON.stringify({ event: "owner_card_receipts_read_failed", code: dbErrorCode(error) }));
  }
  return null;
}
