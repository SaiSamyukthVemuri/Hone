import "server-only";
import type { SmsSkipReason } from "@/lib/sms/delivery-ledger";
import type { WaitlistTextChoice } from "@/lib/sms/waitlist-reconsent-store";

export async function textChoiceSkip(read: () => Promise<WaitlistTextChoice>): Promise<SmsSkipReason | null> {
  const choice = await read();
  if (!choice.ok) return "suppression_check_failed";
  return choice.emailOnly ? "no_consent" : null;
}

export function rememberTextChoice(read: () => Promise<WaitlistTextChoice>) {
  let seen: WaitlistTextChoice | null = null;
  return {
    read: async (): Promise<WaitlistTextChoice> => (seen = await read()),
    // Security: a texts agreement names one sending number; from any other number it gives no permission.
    senderSkip: (sending: string | null): SmsSkipReason | null =>
      seen?.ok && seen.agreementSender !== undefined && seen.agreementSender !== sending ? "no_consent" : null,
  };
}
