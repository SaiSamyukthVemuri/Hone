import { createAdminClient } from "@/lib/supabase/admin-server";

export async function paidAwaitingAcceptance(verifiedEmail: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("hone_owner_signup_state", { p_email: verifiedEmail });
    return !error && !!data && typeof data === "object" && (data as { paid_attempt?: unknown }).paid_attempt === true;
  } catch {
    return false;
  }
}
