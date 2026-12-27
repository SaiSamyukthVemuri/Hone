import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hashFingerprint } from "@/lib/portal/tokens";
import { isTextablePhone, normalizePhoneForSms } from "@/lib/sms/phone";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";

export async function firstBookingSmsFingerprint(
  admin: SupabaseClient,
  client: { phone: string | null; sms_consent_at: string | null; sms_opted_out_at: string | null },
  opts: { recordedOnly: boolean } = { recordedOnly: false },
): Promise<string | null> {
  const phone = normalizePhoneForSms(client.phone);
  if (!phone || !isTextablePhone(phone) || client.sms_consent_at || client.sms_opted_out_at) return null;
  const verdict = await lookupPhoneWideSuppression(admin, phone, opts).catch(() => null);
  return verdict?.ok && !verdict.suppressed ? hashFingerprint(client.phone) : null;
}
