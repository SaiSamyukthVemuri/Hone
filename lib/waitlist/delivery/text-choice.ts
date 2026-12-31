import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sharedNumberReach } from "@/lib/sms/consent-ledger";
import { readSmsPermissionFacts } from "@/lib/sms/consent-ledger-store";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { ledgerPhoneMode } from "@/lib/sms/phone-hash";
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

type InvitationEvidence =
  | { kind: "insufficient"; skip: "no_consent" | "suppression_check_failed" }
  | { kind: "email_only"; skip: "no_consent" }
  | { kind: "versioned"; skip: null; sender?: string }
  | { kind: "sms_otp"; skip: null; sender: string };

export async function invitationEvidence(
  read: () => Promise<WaitlistTextChoice>,
  input: { versioned: boolean; phone: string; afterStart?: boolean },
): Promise<InvitationEvidence> {
  const absent = { kind: "insufficient", skip: "no_consent" } as const;
  // Security: A START reply cannot assume the client confirmed a code after the prior STOP.
  if (!input.versioned && input.afterStart) return absent;
  const choice = await read();
  if (!choice.ok) return { kind: "insufficient", skip: "suppression_check_failed" };
  if (choice.emailOnly) return { kind: "email_only", skip: "no_consent" };
  if (choice.currentEntry && !choice.currentEntry.smsConsent) return absent;
  if (input.versioned) return { kind: "versioned", skip: null, sender: choice.agreementSender };

  // Constraint: 0428 verifies this entry's fixed phone and 0476 binds its latest sender.
  const entry = choice.currentEntry;
  if (!entry || normalizePhoneForSms(entry.phone) !== input.phone || !choice.agreementSender) return absent;
  return { kind: "sms_otp", skip: null, sender: choice.agreementSender };
}

// Security: Even after START, 0476 cannot prove the code was confirmed after an applicable STOP.
export async function otpHistorySkip(admin: SupabaseClient, phone: string, sender: string): Promise<SmsSkipReason | null> {
  const mode = ledgerPhoneMode(phone);
  if (!mode.ok || !mode.hashed) return "suppression_check_failed";
  const history = await readSmsPermissionFacts(admin, null, phone);
  if (!history.ok || history.facts.phone !== phone || !history.sharedStopAccounts) return "suppression_check_failed";
  const shared = sharedNumberReach();
  for (const keyword of history.facts.keywords) {
    if (!keyword.sender || normalizePhoneForSms(keyword.sender) !== keyword.sender || !keyword.lastStopAt) return "suppression_check_failed";
    if (keyword.sender === sender || shared === "unknown" ||
        (typeof shared === "object" && (shared.number === sender || shared.number === keyword.sender))) return "no_consent";
  }
  return null;
}
