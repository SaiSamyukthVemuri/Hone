import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function readStudioLive(admin: SupabaseClient, studioId: string): Promise<boolean | null> {
  const [settings, attempts] = await Promise.all([
    admin.from("studio_payment_settings").select("studio_id").eq("studio_id", studioId).eq("stripe_livemode", true).not("stripe_account_id", "is", null).limit(1),
    admin.from("payment_charge_attempts").select("id").eq("studio_id", studioId).eq("stripe_livemode", true).eq("status", "succeeded").limit(1),
  ]);
  if (settings.error || attempts.error) return null;
  return (settings.data?.length ?? 0) > 0 || (attempts.data?.length ?? 0) > 0;
}
