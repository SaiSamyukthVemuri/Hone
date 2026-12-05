// THE ONE LIST of the inbound SMS words Hone acts on. Pure and browser-safe (no node import), so the inbound route
// (lib/sms/twilio.ts builds its matchers from these arrays) and the public pages that describe them
// (lib/sms/appointment-sms-copy.ts builds their sentences from these arrays) read the same values and cannot drift.
// tests/lib/sms/public-sms-reply-copy.test.ts pins both directions.

// Twilio's default Advanced Opt-Out keyword lists (Twilio Help Center, "Twilio support for opt-out keywords (SMS STOP filtering)" and
// "What are the default opt-out, opt-in and help keywords?"): opt-out STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, plus OPTOUT and
// REVOKE (added to the defaults for the 2025 CTIA revocation rules); opt-in START, YES, UNSTOP (YES deferred, below); help HELP, INFO.
export const SMS_OPT_OUT_KEYWORDS: ReadonlyArray<string> = [
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "OPTOUT",
  "REVOKE",
];

// START / UNSTOP: the holder's re-opt-in (0410). It never creates consent: it only lifts that phone's STOP on the number it was sent to,
// and the send-time verdict still needs a consent the client gave that studio for the purpose (lib/sms/consent-ledger.ts).
// YES is a Twilio default opt-in keyword but is NOT honoured here yet: a client answering "yes" to a confirmation is not asking to resume
// texting. OPEN RULING (Sam, R-AMB-4); adding it is this one list. Loose wording ("stop texting me") is likewise an open ruling.
export const SMS_START_KEYWORDS: ReadonlyArray<string> = ["START", "UNSTOP"];

// HELP and INFO: a REPLY to the person who wrote in, never a proactive send, and it touches no data. A studio-specific HELP text comes
// with per-studio numbers (a later PR).
export const SMS_HELP_KEYWORDS: ReadonlyArray<string> = ["HELP", "INFO"];

// FREE-TEXT OPT-OUTS (Sam, 4 Dec 2026). Clear plain-language requests count as STOP. Twilio and the carriers do NOT act on these (only on
// the keywords above), so for them Hone's own suppression is the only block. Conservative on purpose: a fixed phrase list, matched against
// the WHOLE message or its FIRST clause (text up to the first . ! ? , ; or line break), case-, punctuation- and apostrophe-insensitive.
// "stop by the front desk", "can you stop the 2pm appointment", "don't stop texting me", "I will stop in at 3" and "text me later" are
// not opt-outs. Anything ambiguous is not a STOP.
/**
 * Where a plain request's FIRST clause ends: the route splits the message at the first of these characters only (a dash or a colon does
 * NOT end it). The public pages print the names, so the printed list and the splitter are one list.
 */
export const FREE_TEXT_CLAUSE_BREAKS: ReadonlyArray<{ char: string; name: string }> = [
  { char: ".", name: "full stop" },
  { char: "!", name: "exclamation mark" },
  { char: "?", name: "question mark" },
  { char: ",", name: "comma" },
  { char: ";", name: "semicolon" },
  { char: "\n", name: "line break" },
];

export const FREE_TEXT_STOP_PHRASES: ReadonlyArray<string> = [
  "stop texting me",
  "stop texting",
  "do not text me again",
  "no more texts please",
  "please stop",
  "stop please",
  "unsubscribe me",
  "remove me",
  "opt me out",
  "opt out",
  "dont text me",
  "do not text me",
  "no more texts",
];
