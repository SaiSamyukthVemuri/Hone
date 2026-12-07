import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { campaignStatusForSender, senderApproval, type SenderApproval } from "./sender-status";
import { resolveStudioSmsSender } from "./studio-sender";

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
