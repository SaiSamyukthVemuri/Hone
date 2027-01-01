import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseJurisdiction } from "@/lib/billing/payment-jurisdiction";

export type StudioSmsCountry = "CA" | "US" | "missing" | "read_failed";

// Constraint: the country is the verified payment jurisdiction (0214), never the timezone.
export async function readStudioSmsCountry(admin: SupabaseClient, studioId: string): Promise<StudioSmsCountry> {
  try {
    const { data, error } = await admin
      .from("studio_payment_jurisdictions")
      .select("payment_country, payment_currency")
      .eq("studio_id", studioId)
      .maybeSingle();
    if (error) return "read_failed";
    if (!data) return "missing";
    const jurisdiction = parseJurisdiction(data as { payment_country?: unknown; payment_currency?: unknown });
    return jurisdiction ? jurisdiction.country : "read_failed";
  } catch {
    return "read_failed";
  }
}
