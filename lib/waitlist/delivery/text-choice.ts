import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsSkipReason } from "@/lib/sms/delivery-ledger";
import { lookupRowStopForSender } from "@/lib/sms/phone-suppression-lookup";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import type { WaitlistTextChoice } from "@/lib/sms/waitlist-reconsent-store";

export async function ownStopStampSkip(
  admin: SupabaseClient,
  studioId: string,
  target: { phone: string | null; smsOptedOutAt: string | null },
): Promise<SmsSkipReason | null> {
  if (!target.smsOptedOutAt) return null;
  if (!target.phone) return "opted_out";
  const sender = await resolveStudioSmsSender(admin, studioId);
  if (!sender.ok) return "opted_out";
  const row = await lookupRowStopForSender(admin, target.phone, sender.senderE164, target.smsOptedOutAt);
  if (!row.ok) return "suppression_check_failed";
  return row.stands ? "opted_out" : null;
}

export async function textChoiceSkip(read: () => Promise<WaitlistTextChoice>): Promise<SmsSkipReason | null> {
  const choice = await read();
  if (!choice.ok) return "suppression_check_failed";
  return choice.emailOnly ? "no_consent" : null;
}
