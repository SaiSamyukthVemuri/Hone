import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readStoredSenderAccount, type SenderKey } from "./sender-account-read";
import { sameAccount, type TwilioAccount } from "./twilio-account";

export type SenderAccountCheck = "same" | "no_sender" | "unassigned" | "not_applied" | "different" | "unreadable";
export type StudioSenderAccount = { ok: true; account: TwilioAccount } | { ok: false; reason: "no_sender" | "not_known" | "stopped" | "unreadable" };

type RecordAlert = typeof import("@/lib/ops/alerts").recordOpsAlert;
const alerted = new Set<string>();
async function alertOnce(event: string, studioId: string | null, details: Record<string, string>, send: (recordOpsAlert: RecordAlert) => Promise<unknown>): Promise<void> {
  console.error(JSON.stringify({ event, ...details, timestamp: new Date().toISOString() }));
  const key = `${event}:${studioId}`;
  if (alerted.has(key)) return;
  alerted.add(key);
  try {
    await send((await import("@/lib/ops/alerts")).recordOpsAlert);
  } catch {
    console.error(JSON.stringify({ event: "sms_sender_account_alert_failed", timestamp: new Date().toISOString() }));
  }
}

const alertUnknown = (studioId: string | null) =>
  alertOnce("sms_sender_account_unknown", studioId, {}, (recordOpsAlert) =>
    recordOpsAlert({
      severity: "critical",
      event: "sms_sender_account_unknown",
      message: "Nobody recorded which Twilio account owns a studio's texting number, so Hone does not use it.",
      studioId,
      route: "lib/sms/sender-account",
    }));

const alertDifferent = (studioId: string | null, using: TwilioAccount["owner"], stored: TwilioAccount["owner"]) =>
  alertOnce("sms_sender_account_mismatch", studioId, { using, stored }, (recordOpsAlert) =>
    recordOpsAlert({
      severity: "critical",
      event: "sms_sender_account_mismatch",
      message: "A studio's sender is recorded on another Twilio account than the one about to be used, so Hone stopped there.",
      studioId,
      route: "lib/sms/sender-account",
      safeDetails: { using, stored },
    }));

// Security: the stored owner is the only thing that picks an account; without one the number is not used.
export async function senderAccountFor(admin: SupabaseClient, key: SenderKey): Promise<StudioSenderAccount> {
  const stored = await readStoredSenderAccount(admin, key);
  if (stored.state === "no_sender") return { ok: false, reason: "no_sender" };
  if (stored.state !== "stored") return { ok: false, reason: "unreadable" };
  if (!stored.account) {
    await alertUnknown(stored.studioId);
    return { ok: false, reason: "not_known" };
  }
  return stored.stopped ? { ok: false, reason: "stopped" } : { ok: true, account: stored.account };
}

// Security: a sender stored on another account, or on none, is never bought for, read or texted from.
export async function checkSenderAccount(
  admin: SupabaseClient,
  using: TwilioAccount,
  key: SenderKey,
  assignment: "historical" | "current" = "historical",
): Promise<SenderAccountCheck> {
  const stored = await readStoredSenderAccount(admin, key);
  if (stored.state !== "stored") return stored.state;
  if (stored.account && sameAccount(stored.account, using)) {
    if (assignment !== "current") return "same";
    // Security: 0650 includes released numbers for late reports unless the lookup also names the studio.
    if (!stored.studioId || !key.phoneNumber) return "unassigned";
    const current = await readStoredSenderAccount(admin, { studioId: stored.studioId, phoneNumber: key.phoneNumber });
    if (current.state === "no_sender") return "unassigned";
    if (current.state !== "stored") return "unreadable";
    if (current.studioId !== stored.studioId || !current.account || !sameAccount(current.account, using)) return "unreadable";
    return "same";
  }
  if (!stored.account) await alertUnknown(stored.studioId);
  else await alertDifferent(stored.studioId, using.owner, stored.account.owner);
  return "different";
}
