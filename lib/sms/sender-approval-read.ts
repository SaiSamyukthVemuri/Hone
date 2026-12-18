import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { campaignStatusForSender, senderApproval, senderTexting, type SenderApproval, type SenderTexting } from "./sender-status";
import { resolveStudioSmsSender } from "./studio-sender";
import { readStudioSmsPauseState } from "./studio-pause";
import { outboundSmsFence } from "./twilio";

export type OwnSenderReading = { approval: SenderApproval; texting: SenderTexting };

export async function readOwnSenderReading(admin: SupabaseClient, studioId: string, phoneNumber: string | null): Promise<OwnSenderReading> {
  const [resolution, state, pause] = await Promise.all([
    resolveStudioSmsSender(admin, studioId),
    Promise.resolve(admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId })).then(
      ({ data, error }) => (error ? null : (data as unknown)),
      () => null,
    ),
    readStudioSmsPauseState(admin, studioId),
  ]);
  return {
    approval: senderApproval(resolution, phoneNumber, campaignStatusForSender(state, phoneNumber), pause === "paused"),
    texting: senderTexting(resolution, pause === "paused", outboundSmsFence().allowed),
  };
}
