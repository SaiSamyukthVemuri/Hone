import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { rowStopStands, sharedNumberReach, stopBlocks } from "./consent-ledger";
import { ledgerAnyStopExists, readSmsPermissionFacts } from "./consent-ledger-store";
import { rpcAcrossStackSignatures } from "./stack-objects";
import { subaccountKey } from "./subaccount-key";
import { isPhoneSuppressedPhoneWide, optedOutRowsForPhone } from "./suppression";
import { isSupportedSmsDestination, normalizePhoneForSms } from "./phone";
import { readProviderStops } from "./twilio";
import { LEGACY_ACCOUNT, legacyCredentials, type TwilioAccount, type TwilioCredentials } from "./twilio-account";
import {
  readClientSuppressionCandidates,
  readProspectSuppressionCandidates,
} from "./suppression-candidates";

export type PhoneSuppressionAnswer = { ok: true; suppressed: boolean } | { ok: false };

export type PhoneSuppressionScope = "waitlist" | "appointment" | "waitlist_send";
type Options = { scope?: PhoneSuppressionScope; sender?: string | null; entryStamp?: string | null; account?: TwilioAccount; recordedOnly?: boolean };

// Constraint: recordedOnly is only for a page that shows the state, never to decide a send or a consent.
export async function lookupPhoneWideSuppression(admin: SupabaseClient, phone: string, opts: Options = {}): Promise<PhoneSuppressionAnswer> {
  const recorded = await lookupRecordedStop(admin, phone, opts);
  const e164 = normalizePhoneForSms(phone);
  if (!recorded.ok || recorded.suppressed || opts.recordedOnly || !e164 || !isSupportedSmsDestination(e164)) return recorded;
  return lookupUnrecordedStop(admin, e164, opts.account ?? LEGACY_ACCOUNT);
}

function logProviderStop(event: string): void {
  console.error(JSON.stringify({ event, timestamp: new Date().toISOString() }));
}

// Security: a STOP to the shared number reaches every studio while its hold is on, so that account is asked too.
async function accountsToAsk(admin: SupabaseClient, account: TwilioAccount): Promise<(TwilioCredentials | null)[] | null> {
  const legacy = legacyCredentials();
  if (account.owner === "legacy") return legacy ? [legacy] : [];
  const key = await subaccountKey(account.accountSid, { admin });
  if (!key.ok) return null;
  const own = { accountSid: account.accountSid, authToken: key.authToken };
  // An unavailable shared history cannot clear a STOP while it still affects this sender.
  return sharedNumberReach() === "over" ? [own] : [own, legacy];
}

// Constraint: a STOP in Hone's own list can be lifted by a START; one that is missing there always holds.
async function lookupUnrecordedStop(admin: SupabaseClient, e164: string, account: TwilioAccount): Promise<PhoneSuppressionAnswer> {
  const accounts = await accountsToAsk(admin, account);
  const reads = accounts && await Promise.all(accounts.map((credentials) =>
    credentials ? readProviderStops(credentials, e164) : { ok: false } as const,
  ));
  const stopSids = reads?.flatMap((r) => (r.ok ? r.stopSids : [])) ?? [];
  if (stopSids.length > 0) {
    const missing = await rpcAcrossStackSignatures(admin, "unrecorded_twilio_messages", [{ p_message_sids: stopSids }]);
    // Constraint: before 0650 nothing can say which STOP is recorded, so each one holds.
    if ((missing.ok && Array.isArray(missing.data) && missing.data.length > 0) || (!missing.ok && missing.notApplied)) {
      logProviderStop("sms_unsaved_stop_held");
      return { ok: true, suppressed: true };
    }
    if (!missing.ok || !Array.isArray(missing.data)) {
      logProviderStop("sms_provider_stop_read_failed");
      return { ok: false };
    }
  }
  if (!reads || reads.some((r) => !r.ok || !r.complete)) {
    logProviderStop("sms_provider_stop_read_failed");
    return { ok: false };
  }
  return { ok: true, suppressed: false };
}

async function lookupRecordedStop(admin: SupabaseClient, phone: string, opts: Options): Promise<PhoneSuppressionAnswer> {
  if (opts.scope === "appointment") return lookupPerSenderStop(admin, phone, opts.sender ?? null, null);
  if (opts.scope === "waitlist_send") return lookupPerSenderStop(admin, phone, opts.sender ?? null, opts.entryStamp ?? null);
  const [clients, prospects, ledger] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
    ledgerAnyStopExists(admin, phone),
  ]);
  if (!clients.ok || !prospects.ok || !ledger.ok) return { ok: false };
  return {
    ok: true,
    suppressed:
      ledger.stopped ||
      isPhoneSuppressedPhoneWide({
        candidates: [...clients.candidates, ...prospects.candidates],
        phone,
      }),
  };
}

async function lookupPerSenderStop(
  admin: SupabaseClient,
  phone: string,
  sender: string | null,
  entryStamp: string | null,
): Promise<PhoneSuppressionAnswer> {
  const [clients, prospects, facts] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
    readSmsPermissionFacts(admin, null, phone),
  ]);
  if (!clients.ok || !prospects.ok) return { ok: false };
  // Constraint: before 0410 is applied, production's rule: any opted-out row for the phone suppresses.
  if (!facts.ok && facts.notApplied) {
    return { ok: true, suppressed: isPhoneSuppressedPhoneWide({ candidates: [...clients.candidates, ...prospects.candidates], phone }) };
  }
  if (!facts.ok) return { ok: false };
  const keywords = facts.facts.phone ? facts.facts.keywords : [];
  if (stopBlocks(keywords, sender)) return { ok: true, suppressed: true };
  const clientRows = optedOutRowsForPhone({ candidates: clients.candidates, phone });
  if (clientRows.some((r) => r.sms_opt_out_source !== "twilio_stop")) return { ok: true, suppressed: true };
  const times = [...clientRows, ...optedOutRowsForPhone({ candidates: prospects.candidates, phone })].map((r) => r.sms_opted_out_at);
  if (entryStamp !== null) times.push(entryStamp);
  if (times.some((t) => !t)) return { ok: true, suppressed: true };
  const stamps = [...new Set(times as string[])];
  const reads = await Promise.all(stamps.map((at) => readSmsPermissionFacts(admin, null, phone, at)));
  if (reads.some((r) => !r.ok)) return { ok: false };
  const suppressed = reads.some((r, i) => r.ok && rowStopStands(r.facts.keywords, sender, stamps[i]!, r.facts.stampExplained === true));
  return { ok: true, suppressed };
}
