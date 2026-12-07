import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { campaignStatusForSender, senderApproval, type SenderApproval } from "./sender-status";
import { resolveStudioSmsSender } from "./studio-sender";

// HON-93: the setup page's ONE service-role read, for the owner's own studio after the owner check. Two READS, no write:
//   - 0423's approved-sender verdict (resolve_approved_studio_sms_sender), the authority on whether texts go;
//   - 0229's recorded campaign status (get_live_studio_sms_sender_registration_state, service_role only), which only refines a
//     "not approved" answer into rejected / suspended so the owner is not told to wait for an approval that will not come.
// Only the derived SenderApproval leaves this module. A failed registration-state read claims nothing about the campaign.
export async function readOwnSenderApproval(admin: SupabaseClient, studioId: string, phoneNumber: string | null): Promise<SenderApproval> {
  const [resolution, state] = await Promise.all([
    resolveStudioSmsSender(admin, studioId),
    Promise.resolve(admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId })).then(
      ({ data, error }) => (error ? null : (data as unknown)),
      () => null,
    ),
  ]);
  return senderApproval(resolution, phoneNumber, campaignStatusForSender(state, phoneNumber));
}
