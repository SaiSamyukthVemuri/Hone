import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { rowStopStands, stopBlocks } from "./consent-ledger";
import { ledgerAnyStopExists, readSmsPermissionFacts } from "./consent-ledger-store";
import { isPhoneSuppressedPhoneWide, optedOutRowsForPhone } from "./suppression";
import {
  readClientSuppressionCandidates,
  readProspectSuppressionCandidates,
} from "./suppression-candidates";


export type PhoneSuppressionAnswer = { ok: true; suppressed: boolean } | { ok: false };

export type PhoneSuppressionScope = "waitlist" | "appointment" | "waitlist_send";

export async function lookupPhoneWideSuppression(
  admin: SupabaseClient,
  phone: string,
  opts: { scope?: PhoneSuppressionScope; sender?: string | null; entryStamp?: string | null } = {},
): Promise<PhoneSuppressionAnswer> {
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
