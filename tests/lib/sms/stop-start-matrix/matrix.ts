// STOP / START / HELP test matrix for the per-studio texting work (PR1 onward).
//
// WHAT THIS IS. The one table of rows every STOP/START implementation must satisfy, written against Sam's decisions of 4 Dec 2026
// (texting-self-serve-plan.md, "Sam's decisions", D1 + D2). It is DATA: matrix.test.ts runs the rows whose seams exist today and
// turns every other row into an `it.todo` that names the exact seam it is waiting on. Nothing here is a verification framework: an
// executable row is an ordinary vitest case on an ordinary Hone function.
//
// THE RULE UNDER TEST (D2 as written, plus Sam's ruling of 4 Dec 2026 on STOP scope):
//   * STOP to studio A's number blocks all texts FROM A's number TO that client phone, including queued reminders, immediately.
//     It has NO effect on studio B's separate number. The stop is keyed on (sender number, client phone).
//   * START restores texting only for the SAME studio number, from the SAME client phone, and only for a purpose that client
//     previously agreed to. No elapsed-time reset (0369's 10-minute rule is dropped). No opt-in for other studios or new purposes.
//   * A STOP to the reserved toll-free number, or to a number owned by no studio, affects only that number.
//   * Email reminders are unaffected.
// D1 adds: each studio sends only from its own approved number; no ready number means email only, no SMS.
//
// TODAY IS DIFFERENT. Production STOP is phone-wide across studios (suppression.ts, COMMS-01B). Rows marked "today" characterize that
// and are replaced by PR1; `prReplaces` lists the existing tests PR1 must replace, not delete, in the same change.
//
// STATUS VALUES
//   executable        runs today against the production seams (base 8314841c3).
//   needs-pr1-seam    waits on a function PR1 has not landed; `seams` names it.
//   needs-harness     needs a heavier route/cron harness, not a PR1 function; `seams` says which.
//   needs-sam-ruling  the rule as written does not decide it; `ambiguity` states the question.

export type RowStatus = "executable" | "needs-pr1-seam" | "needs-harness" | "needs-sam-ruling";

export type MatrixRow = {
  id: string;
  group: "parse" | "stop" | "start" | "queue" | "duplicate" | "wrong-studio";
  title: string;
  given: string;
  when: string;
  /** Observable outcomes, in the words a reviewer would check. */
  expect: readonly string[];
  status: RowStatus;
  /** Existing tests that already pin part of this row. Cited, not duplicated. */
  coveredBy?: readonly string[];
  /** The exact function or harness the row is waiting on (needs-* rows). */
  seams?: readonly string[];
  /** The open question for Sam (needs-sam-ruling rows, and executable rows that pin a contested rule). */
  ambiguity?: string;
  /** Existing tests that pin today's behaviour and that PR1 must REPLACE (not delete) when it changes the rule. */
  prReplaces?: readonly string[];
};

export const MATRIX: readonly MatrixRow[] = [
  // ---------------------------------------------------------------- parse
  {
    id: "P1",
    group: "parse",
    title: "STOP family keywords, case and whitespace",
    given: "an inbound body",
    when: "the body, trimmed and upper-cased, is exactly STOP, STOPALL, UNSUBSCRIBE, CANCEL, END or QUIT",
    expect: [
      "parses as stop for every member, in any case, with leading or trailing spaces, tabs, newlines or NBSP",
      "does not parse as stop: STOPP, S T O P, an empty body, null, undefined",
    ],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-prospect-stop.test.ts (route level, one keyword)"],
  },
  {
    id: "P1b",
    group: "parse",
    title: "Trailing punctuation after a STOP word still opts out",
    given: "an inbound body of a STOP family word followed by punctuation",
    when: "the body is parsed",
    expect: ["'Stop.' and 'STOP!' parse as stop (OPS told PR1 to tolerate trailing punctuation)", "the word must still be the whole body apart from punctuation and whitespace: 'STOPP.' is not a stop"],
    status: "needs-pr1-seam",
    seams: ["isStopKeyword (or its PR1 replacement) tolerant of trailing . ! ? and whitespace; today it returns false for 'Stop.'"],
  },
  {
    id: "P1c",
    group: "parse",
    title: "Longer natural-language opt-outs",
    given: "'stop texting me', 'please stop', 'STOP PLEASE', 'stop everything'",
    when: "the body is parsed",
    expect: ["today none of them opts out; undecided whether they should"],
    status: "needs-sam-ruling",
    ambiguity:
      "R-AMB-3: should free-text opt-outs ('stop texting me') be honoured? Pending Sam's answer; left todo, not pinned either way.",
  },
  {
    id: "P2",
    group: "parse",
    title: "START family words are never read as STOP or HELP",
    given: "an inbound body of START, UNSTOP or YES",
    when: "the production parsers run",
    expect: ["isStopKeyword is false", "isHelpKeyword is false"],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-help.test.ts ('nothing else changes')"],
  },
  {
    id: "P3",
    group: "parse",
    title: "START keyword parsing",
    given: "an inbound body",
    when: "the body, trimmed and upper-cased, is START or UNSTOP",
    expect: [
      "parses as start for START and UNSTOP in any case and whitespace",
      "does not parse as start: START NOW, restart, STARTED, an empty body",
    ],
    status: "needs-pr1-seam",
    seams: ["isStartKeyword(body): boolean in lib/sms/twilio.ts (0369 branch g/0369-phone-stop has one; port it)"],
  },
  {
    id: "P3b",
    group: "parse",
    title: "Does YES restore texting?",
    given: "an inbound body of YES",
    when: "the body is parsed",
    expect: ["today and in 0369 it is NOT a start keyword; undecided whether it should be"],
    status: "needs-sam-ruling",
    ambiguity:
      "R-AMB-4: Twilio's own opt-in keywords include YES. 0369 excluded YES because a client answering 'yes' to a confirmation text is not asking to resume texting. Pending Sam's answer; left todo, not pinned.",
  },
  {
    id: "P4",
    group: "parse",
    title: "HELP and INFO never change state",
    given: "an inbound HELP or INFO from any phone, stopped or not",
    when: "the route handles it",
    expect: [
      "TwiML reply with the program text",
      "no database client is created, so nothing is read or written; the stop state of a stopped phone is unchanged",
      "the body and the numbers are not logged",
    ],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-help.test.ts"],
  },

  // ----------------------------------------------------------------- stop
  {
    id: "S1",
    group: "stop",
    title: "STOP blocks every SMS purpose, not only reminders",
    given: "a client who texted STOP",
    when: "a confirmation, a 24h reminder, a 2h reminder, a waitlist invitation or a join acknowledgement is considered",
    expect: [
      "appointment gate refuses with client_opted_out for all three appointment texts",
      "the phone-wide lookup used by the waitlist senders reports the phone as suppressed",
    ],
    status: "executable",
    coveredBy: ["tests/lib/sms/consent-gate.test.ts", "tests/lib/sms/suppression.test.ts"],
  },
  {
    id: "S2",
    group: "stop",
    title: "STOP from an unknown or unusable phone changes nothing",
    given: "no client or prospect row matches the sender, or the sender has no digits",
    when: "STOP is handled",
    expect: ["no rows selected for opt-out", "nothing already-opted-out is counted", "the response is the empty 200 TwiML"],
    status: "executable",
    coveredBy: ["tests/lib/sms/suppression.test.ts"],
  },
  {
    id: "S3",
    group: "stop",
    title: "Phone formatting does not decide who is stopped",
    given: "a stored phone '647-555-1234' and an inbound From '+16475551234'",
    when: "STOP is handled",
    expect: ["the stored row is selected"],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-prospect-stop.test.ts ('matching is by phone, not by string')"],
  },

  // ---------------------------------------------------------------- queue
  {
    id: "Q1",
    group: "queue",
    title: "STOP then a reminder for the same studio: no SMS, email still sent",
    given: "client C at studio A, SMS consented, appointment inside the 24h window; C texts STOP to A's number",
    when: "the reminder cron considers the appointment",
    expect: [
      "the SMS gate refuses (client_opted_out), nothing is claimed, no provider call",
      "the email reminder for the same appointment is still sent, once",
    ],
    status: "needs-harness",
    seams: [
      "cron-level case in tests/app/api/cron/ (reuse reminder-sms-accounting.test.ts harness): opted-out client, assert sms skipped AND email claim made",
    ],
    coveredBy: ["SMS half: matrix.test.ts Q1-gate (pure)"],
  },
  {
    id: "Q1-gate",
    group: "queue",
    title: "The SMS gate half of Q1 (pure)",
    given: "a consented client with sms_opted_out_at set, every studio switch on",
    when: "confirmation, reminder_24h and reminder_2h are gated",
    expect: ["all three refuse with client_opted_out; the same client without the stamp passes"],
    status: "executable",
  },
  {
    id: "Q2",
    group: "queue",
    title: "A reminder already selected by the cron when STOP lands is suppressed at send time",
    given: "the cron selected the appointment while the client was still consented; STOP lands before dispatch",
    when: "the cron refreshes the client row and the helper runs its gate",
    expect: [
      "gate on the stale snapshot would pass (that is the hazard)",
      "gate on the refreshed row refuses, so nothing is claimed or sent",
      "the same holds on a RETRY fire after an earlier definite refusal: the gate runs on every fire, not once",
    ],
    status: "executable",
    coveredBy: ["app/api/cron/appointment-reminders/route.ts re-reads the client immediately before dispatch ('Candidate eligibility is only a snapshot')"],
  },
  {
    id: "Q2b",
    group: "queue",
    title: "STOP landing between the refresh and the provider call",
    given: "the gate passed on a refreshed row; STOP lands before sendSmsSafely",
    when: "the reminder is sent",
    expect: [
      "a send-time verdict re-reads stop facts inside the claim (or immediately before the provider call), so the remaining window is the claim's own transaction, not the cron's snapshot",
    ],
    status: "needs-pr1-seam",
    seams: ["the PR5 send verdict evaluated inside claim_reminder_sms_send, or one pre-provider re-read of the stop facts; a DB/RPC-level test, not a mock"],
  },
  {
    id: "Q3",
    group: "queue",
    title: "A queued waitlist text after STOP",
    given: "a waitlist invitation or join acknowledgement claimed before STOP",
    when: "the delivery runs after STOP",
    expect: ["refused as suppressed at send time, no provider call"],
    status: "needs-harness",
    seams: ["lib/waitlist/delivery/sms.ts and join-ack-sms.ts already read lookupPhoneWideSuppression; add a stop-lands-after-claim case to their existing tests"],
  },

  // ------------------------------------------------------------ duplicates
  {
    id: "D1",
    group: "duplicate",
    title: "The same STOP delivered twice (same MessageSid)",
    given: "STOP from P to A's number, delivered twice with one MessageSid",
    when: "the second delivery is handled",
    expect: [
      "selection after the first stamp finds nothing new and counts the rows as already opted out",
      "no second opt-out stamp, no second audit row",
      "the HTTP response is identical: 200, empty TwiML",
    ],
    status: "executable",
    coveredBy: ["tests/app/api/twilio-inbound-prospect-stop.test.ts ('retries are harmless')"],
  },
  {
    id: "D1-ledger",
    group: "duplicate",
    title: "One consent-ledger event per MessageSid",
    given: "the PR1 ledger records stop and start events",
    when: "the same MessageSid arrives twice, including concurrently",
    expect: ["exactly one event row (unique on the provider message id)", "both deliveries answer 200 with the same body", "a failed first delivery that returned 500 is retried and then records exactly one"],
    status: "needs-pr1-seam",
    seams: ["the ledger insert keyed on (MessageSid) with ON CONFLICT DO NOTHING, and a decideStop that reports 'duplicate' vs 'recorded'"],
  },
  {
    id: "D2",
    group: "duplicate",
    title: "A duplicate START",
    given: "P was stopped, then restored by START; START arrives again (same or different MessageSid)",
    when: "the second START is handled",
    expect: ["restores nothing further, writes no second restore event", "response unchanged", "consent for the agreed purposes is exactly what it was after the first START"],
    status: "needs-pr1-seam",
    seams: ["decideStart(...) returning a no-op outcome when nothing is stopped"],
  },
  {
    id: "D3",
    group: "duplicate",
    title: "START and STOP arriving out of order",
    given: "STOP returned 500 and is retried by Twilio after the client's later START was processed",
    when: "the retried STOP is handled",
    expect: ["state is decided by processing order: the redelivered STOP re-stops the client (fail-closed)", "ACCEPTED outcome (Sam, 4 Dec 2026), pinned as such unless PR1 has a provider ordering key"],
    status: "needs-pr1-seam",
    seams: ["decideStop / decideStart applied in processing order; if PR1 adds a provider ordering key this row is revisited, not deleted"],
  },

  // ---------------------------------------------------------------- start
  {
    id: "T1",
    group: "start",
    title: "START to A after STOP restores only A's previously agreed purposes",
    given: "P agreed to appointment_confirmations and appointment_reminders at A's number, then texted STOP to A",
    when: "P texts START to A's number",
    expect: ["both purposes are sendable again immediately", "the restore is recorded as an event, with the MessageSid"],
    status: "needs-pr1-seam",
    seams: ["decideStart({ studioNumber, phoneE164, agreedPurposes, stopState, messageSid }) -> { restoredPurposes, event }", "the PR1 consent ledger read of agreed purposes per (studio, phone)"],
  },
  {
    id: "T2",
    group: "start",
    title: "START never grants a purpose the client did not agree to",
    given: "P agreed to confirmations only at A; STOP; START",
    when: "START is handled",
    expect: ["confirmations restored; reminders stay blocked", "a purpose never agreed (e.g. a future waitlist purpose) stays blocked", "no new consent row is written"],
    status: "needs-pr1-seam",
    seams: ["decideStart as above, with agreedPurposes a strict subset of the enum"],
  },
  {
    id: "T3",
    group: "start",
    title: "No time reset: START works after any elapsed time",
    given: "STOP then START after 0 seconds, 9 min 59 s, 10 min, 10 min 1 s, 30 days",
    when: "START is handled",
    expect: ["restores in every case (0369's 10-minute rule is gone)"],
    status: "needs-pr1-seam",
    seams: ["decideStart must take no clock input; a table test over the elapsed times, plus a source check that no interval literal remains in the migration"],
  },
  {
    id: "T4",
    group: "start",
    title: "START with nothing to restore",
    given: "P never texted STOP",
    when: "P texts START to A's number",
    expect: ["no-op: no ledger event, no consent created, empty reply"],
    status: "needs-pr1-seam",
    seams: ["decideStart no-op outcome"],
  },
  {
    id: "T5",
    group: "start",
    title: "START after the client's phone was corrected",
    given: "P agreed at A, then A's record was changed to phone P2; P texts STOP then START",
    when: "START is handled from P",
    expect: ["restores nothing for the client now on P2 (consent is bound to the number it was given for)", "START from P2 restores nothing either, P2 never agreed"],
    status: "needs-pr1-seam",
    seams: ["the PR1 ledger keys agreement on (studio, E.164 phone, purpose); decideStart reads that, not clients.phone"],
  },

  // --------------------------------------------------------- wrong-studio
  {
    id: "W1",
    group: "wrong-studio",
    title: "STOP to A's number does not touch B's number",
    given: "the same phone P is a client at studio A and studio B (different numbers); P texts STOP to A's number",
    when: "A and B each consider a reminder, a confirmation or a waitlist text for P",
    expect: [
      "A: refused for every purpose, queued reminders included, from the moment of STOP",
      "B: unaffected; B still sends from B's number if its own consent, number and campaign allow it",
      "only (A's number, P) is stopped; no row or event exists for (B's number, P)",
    ],
    status: "needs-pr1-seam",
    seams: ["decideStop keyed on (sender number, client phone)", "the send verdict reading stop facts for (the studio's own number, the phone), never for the phone alone"],
  },
  {
    id: "W1-today",
    group: "wrong-studio",
    title: "TODAY: one STOP selects the phone's rows in every studio, whatever number it arrived on",
    given: "the same phone is a client at studio A and studio B; P texts STOP to A's number",
    when: "B considers a reminder for P",
    expect: ["both client rows are selected by the one inbound STOP", "B's gate refuses client_opted_out", "this is the behaviour Sam's 4 Dec ruling REMOVES; PR1 replaces it"],
    status: "executable",
    coveredBy: ["tests/lib/sms/suppression.test.ts", "tests/app/api/twilio-inbound-prospect-stop.test.ts"],
    prReplaces: [
      "tests/lib/sms/suppression.test.ts > 'the two suppression scopes are named and different' > 'carrier suppression is sender-scoped; Hone suppression is phone-wide'",
      "tests/lib/sms/suppression.test.ts > 'PHONE_WIDE_HONE_SUPPRESSION across two studio senders' > \"STOP on studio A's number opts the same person out of studio B\"",
      "tests/lib/sms/suppression.test.ts > 'PHONE_WIDE_HONE_SUPPRESSION across two studio senders' > 'the number the STOP arrived on is not an input at all'",
      "tests/lib/sms/suppression.test.ts > 'PHONE_WIDE_HONE_SUPPRESSION across two studio senders' > 'opting out through one studio blocks sending from the other'",
      "tests/lib/sms/suppression.test.ts > 'MUTATION CONTROL (suppression rule)' > 'scoping the opt-out to the receiving studio leaves studio B sending' (its premise inverts)",
      "tests/lib/sms/suppression.test.ts > '0208 — isPhoneSuppressedPhoneWide' > 'is true when ANY row with this number, in ANY studio, already said STOP'",
      "tests/app/api/twilio-inbound-prospect-stop.test.ts > 'suppression stays phone-wide across studios' > 'prospect rows in different studios are all suppressed'",
      "tests/app/api/twilio-inbound-prospect-stop.test.ts > 'suppression stays phone-wide across studios' > 'the sender the STOP arrived on cannot narrow it'",
      "tests/app/api/twilio-inbound-prospect-stop.test.ts > 'the route holds no second suppression rule' > 'uses the shared selector and passes no studio or sender to it'",
      "tests/app/api/twilio-inbound-prospect-stop.test.ts > the audit metadata assertion suppression_scope phone_wide (line 148 at base 8314841c3)",
    ],
    ambiguity:
      "OPS named two tests in suppression.test.ts. This list is wider on purpose: the others pin the same phone-wide rule and will go red in PR1 too. Replace each with its number-scoped counterpart; do not delete the intent (a STOP must never miss on formatting, retries stay harmless).",
  },
  {
    id: "W2",
    group: "wrong-studio",
    title: "START to B's number restores nothing for A",
    given: "P agreed at A and texted STOP to A's number; P texts START to B's number",
    when: "START is handled",
    expect: ["A stays stopped", "B has no stop for P, so B is a no-op (T4); B restores nothing and creates no consent"],
    status: "needs-pr1-seam",
    seams: ["decideStart keyed on the number the message arrived on (To) and the sender phone; never on the phone alone", "inbound routing by To (PR5)"],
  },
  {
    id: "W3",
    group: "wrong-studio",
    title: "START from a different phone than the one that agreed",
    given: "P agreed at A; P2 (another phone) texts START to A's number",
    when: "START is handled",
    expect: ["nothing is restored for P; P2 has no agreed purposes, so nothing for P2 either"],
    status: "needs-pr1-seam",
    seams: ["decideStart keyed on the sender phone"],
  },
  {
    id: "W4",
    group: "wrong-studio",
    title: "STOP or START to the reserved toll-free number, or to a number owned by no studio",
    given: "P texts STOP to Hone's reserved toll-free, a released number or an unknown number",
    when: "STOP or START is handled",
    expect: [
      "STOP affects only that number: no studio's texts to P are stopped",
      "START restores nothing for any studio (that number has no studio and no agreed purposes)",
      "the response is the empty 200",
    ],
    status: "needs-pr1-seam",
    seams: ["decideStop / decideStart accepting a To that resolves to no studio, recording a stop for (that number, P) only", "To -> studio-number resolution returning 'none'"],
  },
  {
    id: "W5",
    group: "wrong-studio",
    title: "A reply to the wrong studio's number never creates consent",
    given: "P agreed only at A; P texts YES or START to B's number",
    when: "the message is handled",
    expect: ["no consent event for B in any case"],
    status: "needs-pr1-seam",
    seams: ["decideStart never inserts into the consent ledger; only record_sms_consent does"],
  },
];

/** Seams the matrix needs that do not exist at base 8314841c3. Names are proposals; the shapes are what matters. */
export const PR1_SEAMS = [
  {
    name: "isStartKeyword(body): boolean (and isStopKeyword tolerating trailing punctuation, P1b)",
    for: ["P3", "P1b"],
    note: "same rule as isStopKeyword: whole body, trimmed, upper-cased",
  },
  {
    name: "decideStop(input) -> { outcome: 'recorded' | 'duplicate' | 'nothing_to_stop'; ... }",
    for: ["D1-ledger", "D3", "W1", "W4"],
    note: "pure; input carries messageSid, senderPhone, studioNumber (or null), the existing stop facts; no clock",
  },
  {
    name: "decideStart(input) -> { outcome: 'restored' | 'noop'; restoredPurposes: Purpose[] }",
    for: ["D2", "T1", "T2", "T3", "T4", "T5", "W2", "W3", "W5"],
    note: "pure; input carries messageSid, senderPhone, studioNumber, agreedPurposes from the consent ledger, current stop facts; takes NO clock input",
  },
  {
    name: "sendVerdict(input) -> { send: boolean; reason }",
    for: ["Q2b"],
    note: "the PR5 send gate: number active AND campaign verified AND consent for the purpose AND not stopped; evaluated at send time",
  },
  {
    name: "resolveInboundStudioNumber(toE164) -> { studioId, numberId } | null",
    for: ["W2", "W4"],
    note: "PR5 routing by the number the message arrived on",
  },
] as const;
