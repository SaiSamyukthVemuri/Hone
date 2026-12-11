import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { rowStopStands, stopBlocks } from "./consent-ledger";
import { ledgerStopStands, readSmsPermissionFacts } from "./consent-ledger-store";
import { isPhoneSuppressedPhoneWide, optedOutRowsForPhone } from "./suppression";
import {
  readClientSuppressionCandidates,
  readProspectSuppressionCandidates,
} from "./suppression-candidates";


export type PhoneSuppressionAnswer = { ok: true; suppressed: boolean } | { ok: false };

export type PhoneSuppressionScope = "waitlist" | "appointment";

export async function lookupPhoneWideSuppression(
  admin: SupabaseClient,
  phone: string,
  opts: { scope?: PhoneSuppressionScope; sender?: string | null } = {},
): Promise<PhoneSuppressionAnswer> {
  if (opts.scope === "appointment") return lookupAppointmentPhoneWideStop(admin, phone, opts.sender ?? null);
  const [clients, prospects, ledger] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
    ledgerStopStands(admin, phone),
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

async function lookupAppointmentPhoneWideStop(admin: SupabaseClient, phone: string, sender: string | null): Promise<PhoneSuppressionAnswer> {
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
  const stamped = optedOutRowsForPhone({ candidates: clients.candidates, phone }).map((r) => ({ ...r, liftable: r.sms_opt_out_source === "twilio_stop" }));
  for (const r of optedOutRowsForPhone({ candidates: prospects.candidates, phone })) stamped.push({ ...r, liftable: true });
  if (stamped.some((r) => !r.liftable || !r.sms_opted_out_at)) return { ok: true, suppressed: true };
  const stamps = [...new Set(stamped.map((r) => r.sms_opted_out_at as string))];
  const reads = await Promise.all(stamps.map((at) => readSmsPermissionFacts(admin, null, phone, at)));
  if (reads.some((r) => !r.ok)) return { ok: false };
  const suppressed = reads.some((r, i) => r.ok && rowStopStands(r.facts.keywords, sender, stamps[i]!));
  return { ok: true, suppressed };
}
