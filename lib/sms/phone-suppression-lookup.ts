import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { rowStopStands, stopBlocks } from "./consent-ledger";
import { ledgerAnyStopExists, readSmsPermissionFacts } from "./consent-ledger-store";
import { isPhoneSuppressedPhoneWide, optedOutRowsForPhone } from "./suppression";
import {
  readClientSuppressionCandidates,
  readProspectSuppressionCandidates,
} from "./suppression-candidates";

// ===========================================================================
// 0208 — PHONE-WIDE STOP, READ AT THE MOMENT IT MATTERS
// ===========================================================================
//
// STOP stamps every matching client and prospect row that exists when it
// arrives. A row created LATER with the same number carries no stamp, so a
// consent recorded or ticked against that number afterwards would otherwise
// look textable. This reads the stamps that already exist, anywhere, and asks
// the one phone-matching law whether this number is among them.
//
// THE CANDIDATE SOURCES ARE THE STOP ROUTE'S OWN, read through the same
// complete reader (lib/sms/suppression-candidates): opted-out `clients`, and
// opted-out prospects through 0202's `waitlist_prospect_suppression_candidates`
// (prospects are readable only through that command). The match is
// `selectHoneSuppressionTargets`, in TypeScript, as 0202 requires.
//
// COMPLETE OR FAIL-CLOSED (Codex P1 4234615485). Each source is read in keyset
// pages past the API's row limit. A failed, incomplete or bounded-out read
// answers `{ ok: false }`: the caller does not text, and says so honestly
// rather than guessing either way.
//
// PII. Nothing here logs a number.
// ===========================================================================

export type PhoneSuppressionAnswer = { ok: true; suppressed: boolean } | { ok: false };

/**
 * HON-93 / 0428: a client's verified waitlist re-consent at ONE studio, as SQL decided it (waitlist_sms_reconsent_state). `lifted` means
 * the re-consent is later, by ledger sequence, than every STOP for the number, and every one of those STOPs was to a studio's own number.
 * `clearedRowIds` are the opted-out client and entry rows whose Twilio-STOP stamps it outranks; nothing else may be discounted.
 */
export type WaitlistLift = { ok: true; lifted: boolean; clearedRowIds: readonly string[] } | { ok: false };

/**
 * Which sends the answer is for. `waitlist` (the default): every stamp is terminal, START restores nothing. `appointment`: STOP is still
 * phone-wide (a STOP to ANY number blocks, whatever number this text would come from), and only an explicit START to the number this text
 * goes from lifts it for that number (see lookupAppointmentPhoneWideStop).
 */
export type PhoneSuppressionScope = "waitlist" | "appointment";

export async function lookupPhoneWideSuppression(
  admin: SupabaseClient,
  phone: string,
  /**
   * `scope`/`sender`: appointment texts pass scope "appointment" and the number the text goes from. `assessLift`: waitlist paths only
   * (invitation and join-acknowledgement texts), never appointment texts. An ASSESSOR, never an answer: it is called here, after this
   * lookup's own ledger and row reads, so it sees every STOP they saw (Codex P1 on #2015). A precomputed lift could predate a STOP the
   * ledger read just found and wrongly discard it.
   */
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
  // 0410 / HON-93: ANY STOP the keyword ledger holds for this phone, at any number and even one a START later lifted (including one from
  // a phone no row carried yet), also suppresses. Waitlist texts are terminal like the row stamps: START does not restore them.
  const suppressed = ledger.stopped || isPhoneSuppressedPhoneWide({ candidates, phone });
  if (!suppressed || !opts.assessLift) return { ok: true, suppressed };

  // 0428: only the client's own verified re-consent at this studio lifts it, and only what SQL vouched for is subtracted: every other
  // matched stamp still suppresses. A failed or thrown lift read leaves the number suppressed.
  let lift: WaitlistLift;
  try {
    // Fresh, and strictly after the reads above: a STOP they saw is above any earlier watermark, so SQL refuses the lift.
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

// ===========================================================================
// APPOINTMENT TEXTS: PHONE-WIDE STOP, EXPLICIT START ONLY (#2047 merged with the 0410 ledger, Sam 7 Dec)
// ===========================================================================
//
// `sender` is the number this text will go from (E.164), or null when it cannot be named. Blocks when EITHER
//   - the keyword ledger holds a STOP that still blocks `sender` (stopBlocks): a STOP sent to ANY number blocks every number, and only a
//     START sent to `sender` after it lifts it for `sender` (Sam, 7 Dec 2026: START restores only the number that received it). With no
//     sender named, any standing STOP blocks; or
//   - a client or prospect row with this number carries a stamp that still stands. A Twilio-STOP stamp (every prospect stamp is one)
//     stands until the ledger holds a START to `sender` LATER than it (any number when `sender` is null; a tie fails closed). START does
//     not clear the stamps, so this is how an explicit START reaches a row the STOP stamped. Any other stamp (a practitioner's
//     withdrawal) is never lifted by START.
// Nothing here creates or restores consent: the send path's own permission check still requires consent for the purpose at the studio.
// Any read that fails or is incomplete answers { ok: false }: the caller sends nothing.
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
