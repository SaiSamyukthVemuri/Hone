import "server-only";
import type { ConfirmationRecoveryProof } from "@/lib/email/client-notice";
import { normalizePhoneForSms } from "./phone";
import { ledgerPhoneArgs } from "./phone-hash";
import type { SmsSendResult } from "./send-appointment";

export function confirmationRecoveryProof(
  sms: SmsSendResult | null | undefined,
  phone: string | null,
): ConfirmationRecoveryProof | null {
  if (sms?.ok !== false) return null;
  let reason: ConfirmationRecoveryProof["reason"];
  if (sms.skipped) {
    if (sms.reason !== "outside_sender_scope" && sms.reason !== "destination_blocked") return null;
    reason = sms.reason;
  } else {
    // Security: the claim also requires terminal evidence for this exact appointment and phone.
    if (sms.retryable !== false || !sms.error) return null;
    reason = "terminal";
  }
  const number = normalizePhoneForSms(phone);
  if (!number) return null;
  const keys = ledgerPhoneArgs(number);
  if (!keys.ok || !keys.args.p_phone_hashes.length) return null;
  return {
    reason, phone: number, phoneHashes: keys.args.p_phone_hashes, keyIds: keys.args.p_key_ids,
  };
}
