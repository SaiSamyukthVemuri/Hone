import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readStoredSenderAccount, type SenderKey } from "./sender-account-read";
import { readStudioSmsCountry } from "./studio-country";
import { accountForCountry, type TwilioAccount } from "./twilio-account";

export type SenderAccountCheck = "same" | "no_sender" | "not_applied" | "different" | "unreadable";

const alerted = new Set<string>();
async function alertDifferent(studioId: string | null, using: TwilioAccount, stored: TwilioAccount | null): Promise<void> {
  console.error(JSON.stringify({ event: "sms_sender_account_mismatch", using, stored: stored ?? "none", timestamp: new Date().toISOString() }));
  const key = `${studioId}:${using}`;
  if (alerted.has(key)) return;
  alerted.add(key);
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "critical",
      event: "sms_sender_account_mismatch",
      message: "A studio's sender is recorded on another Twilio account than the one about to be used, so Hone stopped there.",
      studioId,
      route: "lib/sms/sender-account",
      safeDetails: { using, stored: stored ?? "none" },
    });
  } catch {
    console.error(JSON.stringify({ event: "sms_sender_account_alert_failed", timestamp: new Date().toISOString() }));
  }
}

// Security: a sender stored on another account, or on none, is never bought for, read or texted from.
export async function checkSenderAccount(admin: SupabaseClient, using: TwilioAccount, key: SenderKey): Promise<SenderAccountCheck> {
  const stored = await readStoredSenderAccount(admin, key);
  if (stored.state !== "stored") return stored.state;
  if (stored.account === using) return "same";
  await alertDifferent(stored.studioId, using, stored.account);
  return "different";
}

// Constraint: before 0650 is applied the number and the country alone decide, as until now.
export const accountAgrees = (check: SenderAccountCheck): boolean => check === "same" || check === "not_applied";

export async function studioTwilioAccount(admin: SupabaseClient, studioId: string): Promise<TwilioAccount | null> {
  const account = accountForCountry(await readStudioSmsCountry(admin, studioId));
  if (!account) return null;
  const check = await checkSenderAccount(admin, account, { studioId });
  return accountAgrees(check) || check === "no_sender" ? account : null;
}
