import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { canonicalClaimPhoneNumber } from "./claim-phone-number";
import type { PickerResume } from "./sender-picker-copy";
import { RECOVERY_ROUTE_BY_ERROR_CODE, type SenderRead } from "./sender-status";

const CLAIM_LEASE_MS = 5 * 60 * 1000;
const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;

export async function readOwnSenderRecovery(
  admin: SupabaseClient,
  read: SenderRead,
  studioId: string,
  ownerUserId: string,
  now = Date.now(),
): Promise<{ attempt: PickerResume; messagingServiceSid: string | null } | null> {
  const sender = read.ok ? read.sender : null;
  if (!sender || sender.studio_id !== studioId || (sender.country !== "US" && sender.country !== "CA")) return null;
  // Security: this timestamp only controls the offer. 0191 checks the lease under lock on submit.
  const nextRetryAt = Date.parse(sender.updated_at) + CLAIM_LEASE_MS;
  const canResume = (sender.status === "provisioning" && now >= nextRetryAt)
    || (sender.status === "error" && RECOVERY_ROUTE_BY_ERROR_CODE[sender.last_error_code ?? ""] === "retry");
  if (!canResume) return null;

  const setup = { country: sender.country, areaCode: sender.requested_area_code } as const;
  if (sender.phone_number) {
    const { data, error } = await admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId });
    const senders: unknown = data?.senders;
    if (error || !Array.isArray(senders) || senders.length !== 1) return null;
    const [live] = senders;
    if (live?.id !== sender.id || live.studio_id !== studioId || live.status !== sender.status || live.phone_number !== sender.phone_number
        || typeof live.messaging_service_sid !== "string" || !MESSAGING_SERVICE_SID.test(live.messaging_service_sid)) return null;
    return { attempt: { ...setup, phoneNumber: sender.phone_number, method: "saved" }, messagingServiceSid: live.messaging_service_sid };
  }

  const { data, error } = await admin.rpc("get_releasable_studio_sms_claim", { p_studio_id: studioId, p_actor_user_id: ownerUserId });
  const claim = Array.isArray(data) && data.length === 1 ? data[0] : null;
  if (error || claim?.result !== "not_releasable" || claim.sender_id !== sender.id) return null;
  const number = canonicalClaimPhoneNumber(claim.claimed_phone_number);
  return number ? { attempt: { ...setup, phoneNumber: number, method: "claimed" }, messagingServiceSid: null } : null;
}
