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
 * Which sends the answer is for. `waitlist` (the default): every stamp is terminal, START restores nothing. `appointment`: STOP is still
 * phone-wide (a STOP standing at ANY number blocks, whatever number this text would come from), and only an explicit START on the number
 * that received it lifts it (see lookupAppointmentPhoneWideStop).
 */
export type PhoneSuppressionScope = "waitlist" | "appointment";

export async function lookupPhoneWideSuppression(
  admin: SupabaseClient,
  phone: string,
  opts: { scope?: PhoneSuppressionScope } = {},
): Promise<PhoneSuppressionAnswer> {
  if (opts.scope === "appointment") return lookupAppointmentPhoneWideStop(admin, phone);
  const [clients, prospects, ledger] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
    ledgerAnyStopExists(admin, phone),
  ]);
  if (!clients.ok || !prospects.ok || !ledger.ok) return { ok: false };
  return {
    ok: true,
    // 0410 / HON-93: ANY STOP the keyword ledger holds for this phone, at any number and even one a START later lifted (including one from
    // a phone no row carried yet), also suppresses. Waitlist texts are terminal like the row stamps: START does not restore them.
    suppressed:
      ledger.stopped ||
      isPhoneSuppressedPhoneWide({
        candidates: [...clients.candidates, ...prospects.candidates],
        phone,
      }),
  };
}

// ===========================================================================
// APPOINTMENT TEXTS: PHONE-WIDE STOP, EXPLICIT START ONLY (#2047 merged with the 0410 ledger, Sam 7 Dec)
// ===========================================================================
//
// Blocks when EITHER
//   - the keyword ledger holds a standing STOP for this phone at ANY number (stopBlocks with no sender: a STOP sent to one studio's
//     number blocks every number), or
//   - a client or prospect row with this number carries a stamp that still stands. A Twilio-STOP stamp (every prospect stamp is one)
//     stands until the ledger holds a START LATER than it (rowStopStands with no sender: a START at any number, a tie failing closed).
//     START does not clear the stamps, so this is how an explicit START reaches a row the STOP stamped. Any other stamp (a
//     practitioner's withdrawal) is never lifted by START.
// A START on another number does not lift a STOP that still stands on the number that received it (the first rule). Nothing here
// creates or restores consent: the send path's own permission check still requires consent for the purpose at the studio.
// Any read that fails or is incomplete answers { ok: false }: the caller sends nothing.
async function lookupAppointmentPhoneWideStop(admin: SupabaseClient, phone: string): Promise<PhoneSuppressionAnswer> {
  const [clients, prospects, facts] = await Promise.all([
    readClientSuppressionCandidates(admin, { optedOutOnly: true }),
    readProspectSuppressionCandidates(admin, { optedOutOnly: true }),
    readSmsPermissionFacts(admin, null, phone),
  ]);
  if (!clients.ok || !prospects.ok || !facts.ok) return { ok: false };
  const keywords = facts.facts.phone ? facts.facts.keywords : [];
  if (stopBlocks(keywords, null)) return { ok: true, suppressed: true };
  const stamped = optedOutRowsForPhone({ candidates: clients.candidates, phone }).map((r) => ({ ...r, liftable: r.sms_opt_out_source === "twilio_stop" }));
  for (const r of optedOutRowsForPhone({ candidates: prospects.candidates, phone })) stamped.push({ ...r, liftable: true });
  const suppressed = stamped.some((r) => !r.liftable || rowStopStands(keywords, null, r.sms_opted_out_at));
  return { ok: true, suppressed };
}
