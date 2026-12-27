import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmsSkipReason } from "@/lib/sms/delivery-ledger";
import { resolveStudioSmsSender, skipReasonForSenderRefusal, type StudioSenderResolution } from "@/lib/sms/studio-sender";
import type { SendSmsResult } from "@/lib/sms/twilio";
import { sameAccount } from "@/lib/sms/twilio-account";

type ApprovedSender = Extract<StudioSenderResolution, { ok: true }>;

export const SMS_RETRY_DELAY_MS = 750;

async function studioSkip(admin: SupabaseClient, studioId: string, first: ApprovedSender): Promise<SmsSkipReason | null> {
  const now = await resolveStudioSmsSender(admin, studioId);
  if (!now.ok) return skipReasonForSenderRefusal(now.reason);
  const unchanged =
    now.source === first.source && sameAccount(now.account, first.account) && now.senderE164 === first.senderE164 && now.messagingServiceSid === first.messagingServiceSid;
  return unchanged ? null : "no_approved_sender";
}

// Security: a pause, a lost sender, a STOP or an email-only choice can land during the wait; all are read again.
export async function sendWithOneRetry(args: {
  admin: SupabaseClient;
  studioId: string;
  sender: ApprovedSender;
  send: () => Promise<SendSmsResult>;
  recipientSkip: () => Promise<SmsSkipReason | null>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ skip: SmsSkipReason } | { skip: null; result: SendSmsResult }> {
  const result = await args.send();
  if (result.ok || result.attempt !== "refused" || !result.retryable) return { skip: null, result };
  await (args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(SMS_RETRY_DELAY_MS);
  const skip = (await studioSkip(args.admin, args.studioId, args.sender)) ?? (await args.recipientSkip());
  return skip ? { skip } : { skip: null, result: await args.send() };
}
