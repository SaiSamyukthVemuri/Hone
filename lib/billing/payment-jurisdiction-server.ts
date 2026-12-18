import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  parseJurisdiction,
  type StudioPaymentJurisdiction,
} from "@/lib/billing/payment-jurisdiction";

// Security: the studio id comes from the server-resolved studio, never from a form.
export type JurisdictionRead =
  | { ok: true; jurisdiction: StudioPaymentJurisdiction }
  | { ok: false; reason: "read_failed" | "missing" | "invalid" };

export async function getStudioPaymentJurisdiction(
  studioId: string,
): Promise<JurisdictionRead> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("studio_payment_jurisdictions")
    .select("payment_country, payment_currency")
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) return { ok: false, reason: "read_failed" };
  if (!data) return { ok: false, reason: "missing" };
  const jurisdiction = parseJurisdiction(data);
  if (!jurisdiction) return { ok: false, reason: "invalid" };
  return { ok: true, jurisdiction };
}
