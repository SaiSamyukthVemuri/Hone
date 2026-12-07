// STOP / START / HELP test matrix for per-studio texting.
//
// WHAT THIS IS. The one table of rows every STOP/START implementation must satisfy, written against Sam's decisions of 4 Dec 2026
// (texting-self-serve-plan.md, "Sam's decisions", D1 + D2 and the STOP-scope ruling). It is DATA: matrix.test.ts runs every row whose seams
// exist and turns the rest into `it.todo`. An executable row is an ordinary vitest case on an ordinary Hone function; nothing here is a
// verification framework.
//
// THE RULE UNDER TEST
//   * STOP to studio A's number blocks all texts FROM A's number TO that client phone, including queued reminders, immediately. It has NO
//     effect on studio B's separate number. The stop is keyed on (sender number, client phone).
//   * START restores texting only for the SAME studio number, from the SAME client phone, and only for a purpose that client previously
//     agreed to. No elapsed-time reset (0369's 10-minute rule is dropped). No opt-in for other studios or new purposes.
//   * A STOP to the reserved toll-free number, or to a number owned by no studio, affects only that number.
//   * Email reminders are unaffected.
// D1: each studio sends only from its own approved number; no ready number means email only, no SMS.
//
// WHAT PR1 DOES AND DOES NOT DO (read before trusting a green row). PR1 decides APPOINTMENT sends per (sender number, phone) in the keyword
// ledger. It deliberately leaves two things phone-wide until per-studio senders exist (PR5): the ROW RECORD an inbound STOP stamps (still
// the waitlist senders' suppression, W6) and an UNKNOWN outbound sender (a Messaging Service names no number, so any standing STOP blocks, W7).
//
// STATUS VALUES
//   executable         runs today against the PR1 seams; a case in matrix.test.ts carries the row id.
//   covered-elsewhere  pinned by an existing test; `coveredBy` names it ("path > 'title'") and the integrity check proves the title exists.
//   waiting-on-pr1-head  Sam has ruled; PR1 is changing code to match. Becomes executable when OPS sends the new PR1 head.
//   waiting-on-pr5     waits on a seam that does not exist yet; `seams` names it.
//   needs-sam-ruling   the rule as written does not decide it; `ambiguity` states the question.

export type RowStatus = "executable" | "covered-elsewhere" | "waiting-on-pr1-head" | "waiting-on-pr5" | "needs-sam-ruling";

export type MatrixRow = {
  id: string;
  group: "parse" | "stop" | "start" | "queue" | "duplicate" | "wrong-studio";
  title: string;
  given: string;
  when: string;
  /** Observable outcomes, in the words a reviewer would check. */
  expect: readonly string[];
  status: RowStatus;
  /** Existing tests that pin all or part of the row. "path > 'title'" entries are checked to exist. */
  coveredBy?: readonly string[];
  /** The function or harness a waiting row needs. */
  seams?: readonly string[];
  /** The open question for Sam, or a caveat on a characterization row. */
  ambiguity?: string;
};

const PERMISSION = "tests/lib/sms/send-appointment-permission.test.ts";
const CRON = "tests/app/api/cron/reminder-archived-client.test.ts";
const DB = "tests/db/sms-consent-stop-start-ledger.db.test.ts";

export const MATRIX: readonly MatrixRow[] = [
  // ---------------------------------------------------------------- parse
  {
    id: "P1",
    group: "parse",
    title: "STOP family keywords, case and whitespace",
    given: "an inbound body",
    when: "the body is STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, OPTOUT or REVOKE",
    expect: [
      "parses as stop for every member, in any case, with leading or trailing spaces, tabs, newlines or NBSP",
      "does not parse as stop: STOPP, S T O P, an empty body, null, undefined",
    ],
    status: "executable",
  },
  {
    id: "P1b",
    group: "parse",
    title: "Trailing punctuation after a STOP word still opts out",
    given: "a STOP family word followed by punctuation",
    when: "the body is parsed",
    expect: ["'Stop.', 'STOP!', 'stop?' and 'quit.' parse as stop", "the word must still be the whole body apart from punctuation and whitespace: 'STOPP.' is not a stop"],
    status: "executable",
  },
  {
    id: "P1c",
    group: "parse",
    title: "Clear free-text opt-outs count as STOP",
    given: "a body from PR1's documented phrase list (FREE_TEXT_STOP_PHRASES): 'stop texting me', 'stop texting', 'do not text me again', 'no more texts please', 'please stop', 'stop please', 'unsubscribe me', 'remove me', 'opt me out', 'opt out', 'don't text me', 'do not text me', 'no more texts'",
    when: "the phrase is the whole message or its first clause (text up to the first . ! ? , ; or line break)",
    expect: [
      "every listed phrase parses as stop, in any case, with or without the apostrophe, with trailing punctuation, and as a first clause ('Stop texting me, thanks')",
      "ambiguous text does NOT: 'stop by the front desk', 'can you stop the 2pm appointment', \"don't stop texting me\", 'I will stop in at 3', 'text me later', 'please stop by at 3', 'remove me from the 2pm slot'",
      "KNOWN LIMIT (pinned as current): 'remove me from your list' is not a STOP",
      "a free-text opt-out is never also a START or a HELP",
    ],
    status: "executable",
    coveredBy: ["tests/lib/sms/consent-ledger.test.ts"],
    ambiguity: "Sam ruled (4 Dec 2026): clear free-text opt-outs are STOP, ambiguous text is not. Twilio and carriers do not act on free text, so Hone's own suppression is the only block.",
  },
  {
    id: "P2",
    group: "parse",
    title: "START family words are never read as STOP or HELP",
    given: "an inbound body of START, UNSTOP or YES",
    when: "the parsers run",
    expect: ["isStopKeyword is false", "isHelpKeyword is false"],
    status: "executable",
  },
  {
    id: "P3",
    group: "parse",
    title: "START keyword parsing",
    given: "an inbound body",
    when: "the body is START or UNSTOP",
    expect: [
      "parses as start in any case, with whitespace and trailing punctuation",
      "does not parse as start: START NOW, restart, STARTED, an empty body, null",
      "never also parses as stop or help",
    ],
    status: "executable",
  },
  {
    id: "P3b",
    group: "parse",
    title: "YES restores nothing",
    given: "an inbound body of YES, in any case or with punctuation, from a stopped phone",
    when: "the body is parsed and the route handles it",
    expect: [
      "isStartKeyword is false, so no START is recorded and nothing is restored",
      "the phone stays stopped (a client answering 'yes' to a confirmation is not asking to resume texting)",
    ],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-stop-start.test.ts > 'YES is not a START'"],
    ambiguity: "Sam ruled (4 Dec 2026): YES is not part of Hone's reactivation.",
  },
  {
    id: "P4",
    group: "parse",
    title: "HELP and INFO never change state",
    given: "an inbound HELP or INFO from any phone, stopped or not",
    when: "the route handles it",
    expect: [
      "TwiML reply with the program text",
      "no database client is created, so nothing is read or written; a stopped phone stays stopped",
      "HELP and INFO never parse as STOP or START",
    ],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-help.test.ts"],
  },

  // ----------------------------------------------------------------- stop
  {
    id: "S1",
    group: "stop",
    title: "STOP blocks every purpose from the number it was sent to",
    given: "a client with consent for both appointment purposes who texted STOP to studio A's number",
    when: "A sends a confirmation, a 24h reminder or a 2h reminder",
    expect: ["the verdict refuses each with reason 'stopped', even though the consent exists", "the row-level phone-wide lookup still reports the phone suppressed for waitlist texts (W6)"],
    status: "executable",
    coveredBy: [`${PERMISSION} > 'a STOP on this sender: skipped 'stopped', no claim, no request'`],
  },
  {
    id: "S2",
    group: "stop",
    title: "STOP from an unknown or unusable phone changes nothing",
    given: "no client or prospect row matches the sender, or the sender has no digits",
    when: "STOP is handled",
    expect: ["no row selected for opt-out", "the ledger records nothing for an unusable phone (nothing_to_stop)", "the response is the empty 200 TwiML"],
    status: "executable",
  },
  {
    id: "S3",
    group: "stop",
    title: "Phone formatting does not decide who is stopped",
    given: "a stored phone '647-555-0101' and an inbound From '+16475550101'",
    when: "STOP is handled",
    expect: ["the stored row is selected"],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-prospect-stop.test.ts > 'matching is by phone, not by string'"],
  },

  // ---------------------------------------------------------------- queue
  {
    id: "Q1",
    group: "queue",
    title: "STOP then a reminder for the same studio: no SMS, email still sent",
    given: "client C at studio A, SMS consented, appointment inside the 24h window; C texted STOP to A's number",
    when: "the reminder cron considers the appointment",
    expect: ["no claim, no provider call", "the email reminder for the same appointment is still sent, once"],
    status: "covered-elsewhere",
    coveredBy: [
      `${CRON} > 'a reminder queued before the STOP: no SMS at send time, and the email reminder still goes, once'`,
      `${CRON} > 'a STOP only in the ledger (no row stamp yet) also blocks the SMS'`,
    ],
  },
  {
    id: "Q1-gate",
    group: "queue",
    title: "Who decides: the row gate or the ledger",
    given: "a consented client with sms_opted_out_at set, every studio switch on",
    when: "the appointment gate runs for confirmation, 24h and 2h",
    expect: [
      "a practitioner's withdrawal, or an opt-out whose source the caller did not read, refuses client_opted_out (terminal, never lifted by START)",
      "an opt-out sourced 'twilio_stop' PASSES the row gate and is decided by the ledger, which refuses 'stopped' for the number the STOP was sent to",
      "the unstopped twin passes both",
    ],
    status: "executable",
  },
  {
    id: "Q2",
    group: "queue",
    title: "A reminder already selected by the cron when STOP lands is suppressed at send time",
    given: "the reminder was selected while the client was still consented; STOP lands before dispatch",
    when: "the helper asks for the verdict at send time",
    expect: [
      "the facts read before the STOP would send (that is the hazard); the facts read after it refuse 'stopped'",
      "the same holds on a RETRY fire after an earlier definite refusal: the verdict runs on every fire",
      "a later START to the same number lifts it again",
    ],
    status: "executable",
    coveredBy: [`${CRON} > 'START to the same number lifts it: the reminder SMS goes (the row stamp is not the authority)'`],
  },
  {
    id: "Q2b",
    group: "queue",
    title: "The verdict is read at send time, before any claim",
    given: "a reminder reaches the helper after STOP",
    when: "the helper runs",
    expect: ["skipped 'stopped', no claim, no provider request", "an unreadable answer fails closed"],
    status: "covered-elsewhere",
    coveredBy: [`${PERMISSION} > 'a STOP on this sender: skipped 'stopped', no claim, no request'`, `${PERMISSION} > 'an unreadable answer fails closed'`],
  },
  {
    id: "Q2c",
    group: "queue",
    title: "STOP landing between the verdict read and the provider call",
    given: "the verdict passed, the claim was taken, and STOP lands before sendSmsSafely",
    when: "the reminder is sent",
    expect: ["the verdict is evaluated inside the claim transaction (or re-read immediately before the provider call), so the window is the claim's own, not claim plus provider latency"],
    status: "waiting-on-pr5",
    seams: ["PR5: the send verdict evaluated inside claim_reminder_sms_send, with a DB-level test; PR1 reads facts BEFORE the claim, so the window is the claim plus the provider round trip"],
  },
  {
    id: "Q3",
    group: "queue",
    title: "A queued waitlist text after STOP",
    given: "a waitlist invitation or join acknowledgement claimed before STOP",
    when: "delivery asks the phone-wide lookup",
    expect: [
      "a STOP in the keyword ledger on the sending number suppresses",
      "STOP then START on that number no longer suppresses (ledger-only stop)",
      "a STOP on another number also suppresses (Sam, 7 Dec 2026: STOP is phone-wide), until a START to the sending number after it",
      "an unreadable ledger answers 'unknown', so nothing is sent",
    ],
    status: "executable",
  },

  // ------------------------------------------------------------ duplicates
  {
    id: "D1",
    group: "duplicate",
    title: "The same STOP delivered twice: the row stamps",
    given: "STOP from P, delivered twice",
    when: "the second delivery is handled",
    expect: ["selection after the first stamp finds nothing new and counts the row as already opted out", "no second stamp, no second audit row"],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-prospect-stop.test.ts > 'an already-opted-out prospect is not re-stamped or re-audited'"],
  },
  {
    id: "D1-ledger",
    group: "duplicate",
    title: "One keyword-ledger event per MessageSid",
    given: "STOP from P to A's number carrying MessageSid S",
    when: "S arrives again",
    expect: [
      "first: recorded; repeat: duplicate (no second event)",
      "no MessageSid is still recorded",
      "an unusable phone is nothing_to_stop; an unknown To is still recorded (it blocks every sender)",
    ],
    status: "executable",
    coveredBy: [DB, "tests/app/api/twilio-inbound-stop-start.test.ts > 'a retried STOP (duplicate MessageSid) still runs the row stamps, so a failed first pass is completed'"],
  },
  {
    id: "D2",
    group: "duplicate",
    title: "A duplicate START",
    given: "P was stopped, then restored by START",
    when: "START arrives again (same or different MessageSid)",
    expect: ["same MessageSid: duplicate; new MessageSid: noop (nothing stands)", "no restored purposes either time; the verdict is exactly what it was after the first START"],
    status: "executable",
  },
  {
    id: "D3",
    group: "duplicate",
    title: "A redelivered older STOP after a later START",
    given: "STOP's first delivery failed (500), the client then sent START, and Twilio redelivers the STOP",
    when: "the redelivery is processed",
    expect: [
      "ACCEPTED (Sam, 4 Dec 2026): events are ordered by receipt, so the redelivered STOP re-stops the client (fail-closed)",
      "if the first delivery had been recorded, the redelivery is a duplicate and changes nothing",
      "revisit only if a provider ordering key exists (Twilio sends no message time on the inbound webhook, per PR1)",
    ],
    status: "executable",
  },

  // ---------------------------------------------------------------- start
  {
    id: "T1",
    group: "start",
    title: "START to A after STOP restores only A's previously agreed purposes",
    given: "P agreed to appointment_confirmations and appointment_reminders at A, then texted STOP to A's number",
    when: "P texts START to A's number",
    expect: ["decideStart restores both purposes", "the verdict is stopped before the START and ok for both after it"],
    status: "executable",
  },
  {
    id: "T2",
    group: "start",
    title: "START never grants a purpose the client did not agree to",
    given: "P agreed to confirmations only at A; STOP; START",
    when: "START is handled",
    expect: ["confirmations restored; reminders stay 'no_consent_for_purpose'", "with no agreement at all nothing is restored and nothing is sendable"],
    status: "executable",
  },
  {
    id: "T3",
    group: "start",
    title: "No time reset: START works after any elapsed time",
    given: "STOP then START after 1 ms, 9 min 59 s, 10 min, 10 min 1 s, 30 days",
    when: "the verdict is read",
    expect: [
      "ok in every case (0369's 10-minute rule is gone)",
      "a START at the very same instant as the STOP stays stopped (equal times fail closed)",
      "decideStart takes no clock, and the 0410 migration carries no interval or minutes literal outside comments",
    ],
    status: "executable",
  },
  {
    id: "T4",
    group: "start",
    title: "START with nothing to restore",
    given: "P never texted STOP, or was already restored, or only an unknown-sender STOP stands",
    when: "P texts START to A's number",
    expect: ["noop: nothing restored, empty reply", "a STOP to ANOTHER number later than A's latest START is NOT nothing: START to A restores A (Sam, 7 Dec 2026)"],
    status: "executable",
  },
  {
    id: "T5",
    group: "start",
    title: "Consent follows the number it was given for, not the client row",
    given: "P agreed at A, then A's client record was changed to phone P2",
    when: "P2 is considered, including after a START from P2",
    expect: [
      "P2 has no worded consent: 'no_consent_for_purpose' (or 'needs_fresh_consent' for an old row-only consent), before and after START",
      "an unusable phone is 'invalid_phone'",
    ],
    status: "executable",
    coveredBy: [DB],
  },

  // --------------------------------------------------------- wrong-studio
  {
    id: "W1",
    group: "wrong-studio",
    title: "STOP to A's number blocks B's number too (Sam, 7 Dec 2026: STOP is phone-wide)",
    given: "P is a client at studio A and studio B (different numbers), consented at both; P texts STOP to A's number",
    when: "A and B each consider any appointment purpose for P",
    expect: ["A: refused 'stopped' for every purpose, queued reminders included", "B: refused 'stopped' too, until P texts START to B's number", "the ledger holds only (A's number, P)"],
    status: "executable",
    coveredBy: ["tests/lib/sms/consent-ledger.test.ts > 'Sam 7 Dec: STOP to A blocks B's separate number too (STOP is phone-wide)'"],
  },
  {
    id: "W1-record",
    group: "wrong-studio",
    title: "The row RECORD stays phone-wide but is not the send authority for appointments",
    given: "the same phone is a client at studios A and B; P texts STOP to A's number",
    when: "the STOP stamps rows, and B considers an appointment text",
    expect: ["both rows are stamped (an audit fact, unchanged)", "B's appointment gate passes a twilio_stop-sourced stamp and the LEDGER decides: A's STOP blocks B until a START to B; a practitioner-sourced stamp still refuses"],
    status: "executable",
    coveredBy: ["tests/lib/sms/suppression.test.ts > 'a Twilio STOP's row stamp is handed to the number-scoped ledger; a practitioner's withdrawal stays terminal'"],
  },
  {
    id: "W2",
    group: "wrong-studio",
    title: "START to B's number restores nothing for A",
    given: "P agreed at A and texted STOP to A's number; P texts START to B's number",
    when: "START is handled",
    expect: ["decideStart restores B only (A's STOP blocked B; START restores the number that received it)", "A stays stopped"],
    status: "executable",
    coveredBy: ["tests/lib/sms/consent-ledger.test.ts > 'START to B does not lift A's STOP'"],
  },
  {
    id: "W3",
    group: "wrong-studio",
    title: "START from a different phone than the one that agreed",
    given: "P agreed and was stopped at A; P2 (another phone) texts START to A's number",
    when: "START is handled",
    expect: ["noop for P2 (no STOP stands for P2), and P stays stopped", "an unusable sender phone restores nothing"],
    status: "executable",
  },
  {
    id: "W4",
    group: "wrong-studio",
    title: "STOP or START to the reserved toll-free, or to a number owned by no studio",
    given: "P texts STOP to Hone's reserved toll-free, a released number or an unknown number",
    when: "STOP or START is handled",
    expect: ["STOP affects only that number: no studio's texts to P are stopped", "START restores nothing for any studio", "the response is the empty 200"],
    status: "waiting-on-pr5",
    seams: ["PR5: To -> studio-number resolution returning 'none', and per-studio outbound senders; until then one shared sender means a STOP to it blocks that sender's texts (W7)"],
  },
  {
    id: "W5",
    group: "wrong-studio",
    title: "A reply to the wrong studio's number never creates consent",
    given: "P agreed only at A; P texts START to B's number",
    when: "the message is handled",
    expect: ["decideStart returns no consent field and restores at most B's number, for purposes P agreed to at B (none here)", "only record_sms_consent writes consent (guarded elsewhere)"],
    status: "executable",
    coveredBy: ["tests/security/sms-consent-writer-guard.test.ts"],
  },
  {
    id: "W6",
    group: "wrong-studio",
    title: "TODAY the waitlist senders are still phone-wide",
    given: "P texted STOP to studio A's number and also has a waitlist entry at studio B",
    when: "B's waitlist invitation or join acknowledgement is considered",
    expect: [
      "Sam's rule (7 Dec 2026) says the STOP to A blocks B too, and only START to B's number could restore B",
      "PR1 keeps the row stamps terminal on the waitlist path ('START does not restore waitlist texts'), so B is suppressed and START cannot lift it",
    ],
    status: "waiting-on-pr5",
    seams: ["PR5: waitlist texts sent from the studio's own number and decided by the same (number, phone) verdict; D1 already says waitlist texts belong to the studio's number"],
  },
  {
    id: "W7",
    group: "wrong-studio",
    title: "TODAY an unknown outbound sender makes any standing STOP block",
    given: "TWILIO_MESSAGING_SERVICE_SID is set, so the outbound number cannot be named",
    when: "the verdict runs for a phone with a standing STOP to ANY number",
    expect: [
      "blocked (fail closed): in effect phone-wide until PR5 names the sender",
      "a START to the number the STOP was sent to lifts it",
      "with only TWILIO_FROM_NUMBER set the sender is that number: a STOP to another number blocks it until a START to it (Sam, 7 Dec 2026)",
    ],
    status: "executable",
    ambiguity: "Characterization of PR1's documented fail-closed choice. If production uses a Messaging Service, Sam's 'no effect on B' is true in the ledger but not yet in effect.",
  },
  // --------------------------------------------------------- legacy / carrier
  {
    id: "L1",
    group: "stop",
    title: "A legacy STOP with no known sender stays suppressed until its scope is resolved: no START and no consent row lifts it",
    given: "a STOP recorded with a null sender (the 0410 backfill, an unusable To, or a 21610 through a Messaging Service), so it blocks every sender",
    when: "a START arrives, or a studio records a new worded consent (facts.consentAt[purpose])",
    expect: [
      "START to any number does not lift it (decideStart is a noop)",
      "no worded consent lifts it, verified or not, before or after the STOP (Sam, 7 Dec 2026: a 0409 consent names the studio, not the sending number)",
    ],
    status: "executable",
    coveredBy: [DB],
  },
  {
    id: "L2",
    group: "stop",
    title: "A Twilio 21610 refusal records a sender-level STOP",
    given: "a send from the deployment's sender X to phone P is refused by Twilio with error code 21610 (an unsubscribed recipient)",
    when: "the refusal is settled (noteProviderOptOut)",
    expect: [
      "exactly one record_sms_provider_stop(X, P) call for a 21610 refusal; none for a success or any other error code",
      "a failed write is swallowed (it never throws) and the next refusal retries",
      "once recorded, sends from X to P are refused 'stopped', and so are sends from another number (phone-wide); a START to X lifts X only",
      "the database writer is idempotent: nothing is written while a STOP stands (covered by the DB test)",
      "with a Messaging Service the sender is unknown and the STOP blocks every sender",
    ],
    status: "executable",
    coveredBy: [DB],
  },
  {
    id: "L2b",
    group: "stop",
    title: "A 21610 after a verified consent records a new sender STOP; no consent lifts any STOP",
    given: "a legacy STOP and a later verified consent (which no longer lifts it, Sam 7 Dec 2026), then Twilio refuses a send with 21610",
    when: "the refusal is settled and the provider STOP is recorded",
    expect: [
      "the verdict blocks on the legacy STOP whatever consent exists",
      "a verified consent does not lift a sender-level STOP either; START to that sender lifts that sender's STOP, and the legacy STOP still blocks",
      "the database writer records a new STOP when the latest consent is newer than the standing one, and stays idempotent otherwise (covered by the DB test)",
    ],
    status: "executable",
    coveredBy: [DB],
  },
  {
    id: "L3",
    group: "stop",
    title: "A STOP stamped only on the row (old route, deploy window) still blocks",
    given: "a client row stamped by a Twilio STOP (rowStopAt) while the keyword ledger holds nothing for that phone",
    when: "an appointment text is considered",
    expect: [
      "refused 'stopped' for every sender, even though the ledger is silent",
      "lifted only by a START from the same sender LATER than the stamp; no consent lifts it, verified or not (Sam, 7 Dec 2026)",
      "a START before the stamp, a START to a different sender, or an earlier consent does not lift it; an unreadable stamp time fails closed",
    ],
    status: "executable",
  },
  {
    id: "L3b",
    group: "stop",
    title: "A row-only stamp is a legacy STOP: START is a no-op and no worded consent lifts it",
    given: "a row-only Twilio STOP stamp (L3), no ledger STOP, and the client texts START to the studio's number",
    when: "the START is handled, and later when the studio records a worded consent",
    expect: [
      "START is a noop: nothing is written, and the stamp still blocks (Sam's option A: an old-route stamp is a shared-number STOP, and START never lifts that)",
      "no worded consent lifts it, verified or not (Sam, 7 Dec 2026: the scope of an unknown-sender STOP stays unresolved)",
      "the verdict's 'later same-sender START' clause (L3) stays, for stamps the new route writes alongside a ledger STOP",
    ],
    status: "executable",
    coveredBy: [DB],
  },

];

/** Seams the waiting rows need. Names are proposals; the shapes are what matters. */
export const PR5_SEAMS = [
  { name: "send verdict evaluated inside claim_reminder_sms_send", for: ["Q2c"], note: "atomic with the claim; DB-level test" },
  { name: "resolveInboundStudioNumber(toE164) -> { studioId, numberId } | null", for: ["W4"], note: "routing by the number the message arrived on" },
  { name: "per-studio outbound sender in the verdict (replaces currentSmsSender)", for: ["W4", "W6", "W7"], note: "a null sender stops meaning 'any STOP blocks'" },
  { name: "waitlist delivery decided by the same (number, phone) verdict", for: ["W6"], note: "retires the row-stamp suppression on that path" },
] as const;
