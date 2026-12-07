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

export type PhoneSuppressionScope = "waitlist" | "appointment";

export async function lookupPhoneWideSuppression(
  admin: SupabaseClient,
  phone: string,
  opts: { scope?: PhoneSuppressionScope; sender?: string | null } = {},
): Promise<PhoneSuppressionAnswer> {
  if (opts.scope === "appointment") return lookupSenderScopedStop(admin, phone, opts.sender ?? null);
  // Constraint: Sam, 7 Dec: only a real START to the studio's number lifts a waitlist STOP.
  if (typeof opts.sender === "string" && opts.sender.length > 0) return lookupSenderScopedStop(admin, phone, opts.sender);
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

async function lookupSenderScopedStop(admin: SupabaseClient, phone: string, sender: string | null): Promise<PhoneSuppressionAnswer> {
  const [clients, prospects, facts] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
    readSmsPermissionFacts(admin, null, phone),
  ]);
  if (!clients.ok || !prospects.ok || !facts.ok) return { ok: false };
  const keywords = facts.facts.phone ? facts.facts.keywords : [];
  if (stopBlocks(keywords, sender)) return { ok: true, suppressed: true };
  const stamped = optedOutRowsForPhone({ candidates: clients.candidates, phone }).map((r) => ({ ...r, liftable: r.sms_opt_out_source === "twilio_stop" }));
  for (const r of optedOutRowsForPhone({ candidates: prospects.candidates, phone })) stamped.push({ ...r, liftable: true });
  const suppressed = stamped.some((r) => !r.liftable || rowStopStands(keywords, sender, r.sms_opted_out_at));
  return { ok: true, suppressed };
}

export async function lookupRowStopForSender(
  admin: SupabaseClient,
  phone: string,
  sender: string,
  rowStopAt: string,
): Promise<{ ok: true; stands: boolean } | { ok: false }> {
  const facts = await readSmsPermissionFacts(admin, null, phone);
  if (!facts.ok) return { ok: false };
  const keywords = facts.facts.phone ? facts.facts.keywords : [];
  return { ok: true, stands: rowStopStands(keywords, sender, rowStopAt) };
}
