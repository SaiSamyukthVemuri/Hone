import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { campaignStatusForSender, isTollFreeNumber, senderApproval, senderTexting, verificationForSender, type SenderApproval, type SenderTexting } from "./sender-status";
import { resolveStudioSmsSender } from "./studio-sender";
import { readStudioSmsPauseState } from "./studio-pause";
import { outboundSmsFence } from "./twilio";

export type OwnSenderReading = { approval: SenderApproval; texting: SenderTexting; reason: string | null };

export async function readOwnSenderReading(admin: SupabaseClient, studioId: string, phoneNumber: string | null): Promise<OwnSenderReading> {
  const [resolution, state, pause] = await Promise.all([
    resolveStudioSmsSender(admin, studioId),
    Promise.resolve(admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId })).then(
      ({ data, error }) => (error ? null : (data as unknown)),
      () => null,
    ),
    readStudioSmsPauseState(admin, studioId),
  ]);
  const verification = isTollFreeNumber(phoneNumber) ? verificationForSender(state, phoneNumber) : null;
  const evidence = isTollFreeNumber(phoneNumber) ? (verification?.status ?? null) : campaignStatusForSender(state, phoneNumber);
  const approval = senderApproval(resolution, phoneNumber, evidence, pause === "paused");
  return {
    approval: state == null && approval === "pending" ? "unknown" : approval,
    texting: senderTexting(resolution, pause === "paused", outboundSmsFence().allowed),
    reason: verification?.reason ?? null,
  };
}
