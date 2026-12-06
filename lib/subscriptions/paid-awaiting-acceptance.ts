import { createAdminClient } from "@/lib/supabase/admin-server";

// 0424 (HON-87) binds a first payment to the studio the operator already made for this owner: one whose pending OWNER invitation names the
// verified email. The subscription then pays for that studio, but the owner has no membership until they accept the invitation, so
// /no-access must stop "confirming your payment" and send them to /accept-invitation (Sam, 6 Dec 2026).
//
// hone_owner_signup_state is service_role only (0424). It is asked ONLY about the signed-in user's own verified email, and only when that
// user's one pending invitation is an owner's (lib/subscriptions/gate-account.ts). A failed read answers false: the page keeps waiting.
export async function paidAwaitingAcceptance(verifiedEmail: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("hone_owner_signup_state", { p_email: verifiedEmail });
    return !error && !!data && typeof data === "object" && (data as { paid_attempt?: unknown }).paid_attempt === true;
  } catch {
    return false;
  }
}
