import "server-only";
import type { SmsSkipReason } from "@/lib/sms/delivery-ledger";
import type { WaitlistTextChoice } from "@/lib/sms/waitlist-reconsent-store";

export async function textChoiceSkip(read: () => Promise<WaitlistTextChoice>): Promise<SmsSkipReason | null> {
  const choice = await read();
  if (!choice.ok) return "suppression_check_failed";
  return choice.emailOnly ? "no_consent" : null;
}
