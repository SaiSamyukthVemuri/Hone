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

export type WaitlistLift = { ok: true; lifted: boolean; clearedRowIds: readonly string[] } | { ok: false };

export type PhoneSuppressionScope = "waitlist" | "appointment";

export async function lookupPhoneWideSuppression(
  admin: SupabaseClient,
  phone: string,
  opts: { scope?: PhoneSuppressionScope; sender?: string | null; assessLift?: () => Promise<WaitlistLift> } = {},
): Promise<PhoneSuppressionAnswer> {
  if (opts.scope === "appointment") return lookupAppointmentPhoneWideStop(admin, phone, opts.sender ?? null);
  const [clients, prospects, ledger] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
    ledgerAnyStopExists(admin, phone),
  ]);
  if (!clients.ok || !prospects.ok || !ledger.ok) return { ok: false };
  const candidates = [...clients.candidates, ...prospects.candidates];
  const suppressed = ledger.stopped || isPhoneSuppressedPhoneWide({ candidates, phone });
  if (!suppressed || !opts.assessLift) return { ok: true, suppressed };

  let lift: WaitlistLift;
  try {
    lift = await opts.assessLift();
  } catch {
    return { ok: true, suppressed: true };
  }
  if (!lift.ok || !lift.lifted) return { ok: true, suppressed: true };
  const cleared = new Set(lift.clearedRowIds);
  return {
    ok: true,
    suppressed: isPhoneSuppressedPhoneWide({ candidates: candidates.filter((c) => !cleared.has(c.id)), phone }),
  };
}

async function lookupAppointmentPhoneWideStop(admin: SupabaseClient, phone: string, sender: string | null): Promise<PhoneSuppressionAnswer> {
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
