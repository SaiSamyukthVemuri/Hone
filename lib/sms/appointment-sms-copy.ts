// THE ONE SOURCE for the appointment-SMS program's wording that a client is shown or sent outside a template:
//   - the opt-in text beside the booking form's checkbox (and its version),
//   - the HELP / INFO auto-reply and the STOP auto-reply,
//   - the program facts the public page /sms-consent prints.
// The booking form, the inbound SMS route and /sms-consent all import from here, so the evidence page cannot drift from what the client
// actually sees and is actually sent (tests/lib/sms/appointment-sms-copy.test.ts pins the wiring).
//
// SCOPE. Appointment confirmations and reminders ONLY (the three bodies in lib/sms/templates.ts). Waitlist texts are a different
// program with their own consent text and are NOT covered by anything here.
//
// VERSIONS. The text version is recorded here, in the PR and on the evidence page, and (0409) in sms_consent_events beside the exact text
// the client saw (appointmentSmsConsentWording). Change the wording -> change the version.
// A consent given before this wording shipped was given under V1 and is NOT widened: it is provably earlier by its
// `sms_consent_at` timestamp. New wording applies only to consents given from now on.

import {
  FREE_TEXT_CLAUSE_BREAKS,
  FREE_TEXT_STOP_PHRASES,
  SMS_HELP_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  SMS_START_KEYWORDS,
} from "./keywords";

/** The wording shown with the checkbox from the release that introduced this file. */
export const APPOINTMENT_SMS_CONSENT_VERSION = "appointment_sms_consent_v2";

/**
 * The form field that carries the version of the wording the booking form RENDERED (this same constant, in the browser's bundle). The
 * server records the consent only when it equals APPOINTMENT_SMS_CONSENT_VERSION, the version whose text it stores; a stale page from an
 * earlier release records nothing (the booking still succeeds).
 */
export const APPOINTMENT_SMS_CONSENT_VERSION_FIELD = "sms_consent_version";

/** The wording every consent given before that release was given under (kept so the evidence page can show it). */
export const APPOINTMENT_SMS_CONSENT_VERSION_V1 = "appointment_sms_consent_v1";
export const APPOINTMENT_SMS_CONSENT_V1 = {
  label: "Text me appointment confirmations and reminders.",
  helper: "You can reply STOP at any time. Email will still be used for appointment messages.",
} as const;

/** The program, named once. */
export const APPOINTMENT_SMS_PROGRAM_NAME = "Hone appointment and waitlist texts";

/** The one contact a client is pointed to for help. A real mailbox the product already names for support. */
export const APPOINTMENT_SMS_SUPPORT_EMAIL = "support@hone.care";

/** Where the client can read the policies. Same-origin paths, never form input. */
export const APPOINTMENT_SMS_PRIVACY_PATH = "/privacy#appointment-text-messages";
export const APPOINTMENT_SMS_TERMS_PATH = "/terms#appointment-text-messages";
/** The short public SMS terms page (program, frequency, rates, HELP/STOP, support). */
export const SMS_TERMS_PATH = "/sms-terms";

/** Waitlist opt-in: a notice shown BESIDE the stored v2 question (the question text itself is unchanged). */
export const WAITLIST_SMS_FREQUENCY = "usually one text when you join and one for each invitation to book";
/** Who appointment texts and waitlist texts go to, in one sentence each. The pages and policies say exactly this. */
export const APPOINTMENT_SMS_AUDIENCE =
  "Appointment texts go to clients who opted in on that studio's booking form; they then cover that client's appointments at that studio, including ones the studio books for them.";
export const WAITLIST_SMS_AUDIENCE =
  "Waitlist texts are sent only to people who agreed: either by answering Yes on the studio's waitlist form, or by telling the studio they agree, which the studio then records in Hone for that studio's waitlist only.";

export const WAITLIST_SMS_NOTICE_LINES: ReadonlyArray<string> = [
  `Texts come from Hone on behalf of the studio you are joining, about this waitlist only: ${WAITLIST_SMS_FREQUENCY}.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out. This applies to this studio's waitlist only.",
  "Consent isn't a condition of joining. If you say No, we email you instead and your place is the same.",
];

/** The checkbox label. `studioName` is the server-resolved studio name, never form input. */
export function appointmentSmsConsentLabel(studioName: string): string {
  const studio = studioName.trim() || "your clinic";
  return `Text me appointment confirmations and reminders from Hone on behalf of ${studio}.`;
}

/** The disclosure lines under the label, in order. */
/** Frequency, in one place: the form, the evidence page and the policies' wording all follow this. A reschedule creates a new booking with its own reminders. */
export const APPOINTMENT_SMS_FREQUENCY =
  "usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again";

export const APPOINTMENT_SMS_CONSENT_DISCLOSURE: ReadonlyArray<string> = [
  `Appointment confirmations and reminders only. Messages: ${APPOINTMENT_SMS_FREQUENCY}.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
  "Consent isn't a condition of booking. Email will still be used for appointment messages.",
];

/**
 * The exact consent wording a client agrees to by ticking the box: the label and every disclosure line, in the order the form shows them
 * (components/sms/AppointmentSmsConsent.tsx renders the same two sources). Stored verbatim in sms_consent_events with
 * APPOINTMENT_SMS_CONSENT_VERSION. `studioName` is the server-resolved studio name, never form input. The policy links are not text.
 */
export function appointmentSmsConsentWording(studioName: string): string {
  return [appointmentSmsConsentLabel(studioName), ...APPOINTMENT_SMS_CONSENT_DISCLOSURE].join("\n");
}

/**
 * Reply to a free-text opt-out ("stop texting me"). Twilio and the carriers confirm a STOP keyword themselves but send nothing for free
 * text, so Hone confirms it. One GSM-7 segment.
 */
export const FREE_TEXT_STOP_REPLY = "You won't get more texts from this number. Reply START to resubscribe.";

/** The free-text opt-out reply when a START to this number could NOT lift the block (an unknown-sender or legacy STOP). */
export const FREE_TEXT_STOP_EMAIL_REPLY = "You won't get more texts from this number. Appointment reminders will come by email.";

/** START reply when texting really is back on: sent only after the send verdict reads ok again (lib/sms/consent-ledger.ts). */
export const START_RESUMED_REPLY = "Texting is back on for appointment messages from this number.";

/** START reply when a block still stands after it (a legacy shared-number STOP, a row-only stamp, a provider block). */
export const START_STILL_BLOCKED_REPLY = "We can't turn texts back on from here yet. You'll keep getting appointment reminders by email.";

/** Reply to HELP and INFO. One GSM-7 segment (checked by a test). */
export const APPOINTMENT_SMS_HELP_REPLY =
  `${APPOINTMENT_SMS_PROGRAM_NAME}: sent by Hone on behalf of your studio. ` +
  `Msg & data rates may apply. Reply STOP to opt out. Help: ${APPOINTMENT_SMS_SUPPORT_EMAIL}`;

// ---------------------------------------------------------------------------
// PUBLIC DESCRIPTION OF THE REPLIES (HON-93). /privacy, /terms, /sms-terms and /sms-consent print these, and they are BUILT from the
// arrays the inbound route matches on (./keywords) and the reply constants above that it sends, so a page cannot list a word the route
// ignores or quote a reply it does not send. Every sentence describes only what app/api/twilio/inbound-sms/route.ts does and what the
// staging pilot can show. tests/lib/sms/public-sms-reply-copy.test.ts pins the pages to these constants and the constants to the matchers.
// ---------------------------------------------------------------------------

/** "A, B or C" over a list of words or quoted phrases. */
function orList(items: ReadonlyArray<string>): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** The opt-out keywords as printed: "STOP, STOPALL, ... or REVOKE". */
export const PUBLIC_SMS_OPT_OUT_WORDS = orList(SMS_OPT_OUT_KEYWORDS);

/** START and UNSTOP as printed. */
export const PUBLIC_SMS_START_WORDS = orList(SMS_START_KEYWORDS);

/** HELP and INFO as printed. */
export const PUBLIC_SMS_HELP_WORDS = orList(SMS_HELP_KEYWORDS);

/** Where a plain request's first clause ends, as printed: "full stop, ..., semicolon or line break". */
export const PUBLIC_SMS_CLAUSE_BREAKS = orList(FREE_TEXT_CLAUSE_BREAKS.map((b) => b.name));

/** The plain-language opt-outs as printed, each in quotes. */
export const PUBLIC_SMS_PLAIN_OPT_OUTS = orList(FREE_TEXT_STOP_PHRASES.map((p) => `"${p}"`));

/**
 * What a STOP blocks, for the SHARED-SENDER pilot (Sam, 5 Dec 2026, on Privacy's 4c). Every public page states STOP's scope with THIS
 * sentence, and nothing here describes per-number behaviour, because none is live.
 *
 * SHARED-SENDER DEPENDENCY. True only while every text leaves from ONE Hone-wide sender (lib/sms/twilio.ts sendSmsSafely; lib/sms/
 * consent-ledger.ts currentSmsSender). BEFORE studio-specific numbers go live (the per-studio senders PR, migration 0423) this sentence, the
 * START lines below and /privacy's opt-out record paragraph MUST be rewritten for per-number behaviour, with tests proving that behaviour,
 * and re-reviewed by Privacy. tests/lib/sms/public-sms-reply-copy.test.ts fails as soon as a send path resolves a studio's own sender.
 */
export const PUBLIC_SMS_STOP_SCOPE =
  "This stops texts from Hone's shared number to that phone, for every studio that uses it, including for client or waitlist records " +
  "added later and any reminder already queued.";

/** The short form for /terms and /sms-terms (privacy prints Privacy's 4c paragraph, which carries the same scope sentence). */
export const PUBLIC_SMS_STOP_SUMMARY =
  `Reply STOP at any time to opt out. ${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages. The other opt-out ` +
  `words and plain requests Hone recognises, and START, are described at ${SMS_TERMS_PATH}.`;

/** How an opt-out is recognised: the keywords, then the plain requests. */
export const PUBLIC_SMS_OPT_OUT_LINES: ReadonlyArray<string> = [
  `Reply ${PUBLIC_SMS_OPT_OUT_WORDS} to opt out. The message must be just that word; capital letters and punctuation at the end do ` +
    "not matter.",
  `Hone also treats these plain requests as an opt-out when they are the whole message, or the part before its first ` +
    `${PUBLIC_SMS_CLAUSE_BREAKS}: ${PUBLIC_SMS_PLAIN_OPT_OUTS}. Capital letters, punctuation and apostrophes do not matter.`,
  `${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages.`,
];

/** What is sent back after an opt-out: nothing from Hone for a keyword, Hone's own line for a plain request. */
export const PUBLIC_SMS_OPT_OUT_REPLY_LINES: ReadonlyArray<string> = [
  "After an opt-out word, Hone does not send a reply of its own; your mobile carrier or our provider, Twilio, may send a standard " +
    "confirmation.",
  `After a plain request, Hone replies: "${FREE_TEXT_STOP_REPLY}" If a later START could not lift that opt-out, Hone's reply to ` +
    `the plain request is instead: "${FREE_TEXT_STOP_EMAIL_REPLY}"`,
];

/**
 * Sam, 7 Dec 2026: START restores texting only from the number it was sent to (lib/sms/consent-ledger.ts stopBlocks / decideStart). A
 * STOP to any number keeps blocking every other number until that number gets its own START.
 */
export const PUBLIC_SMS_START_NUMBER_SCOPE = "A START turns texts back on only from the number you send it to.";

/** START / UNSTOP: what it does and every reply Hone can send to it. */
export const PUBLIC_SMS_START_LINES: ReadonlyArray<string> = [
  `Reply ${PUBLIC_SMS_START_WORDS} to Hone's shared number to ask for texts to resume. ${PUBLIC_SMS_START_NUMBER_SCOPE} It turns back ` +
    "on only appointment texts you had already agreed to with a studio; it never signs you up for anything new. Replying YES does not " +
    "turn texts back on.",
  `When texts are back on, Hone replies: "${START_RESUMED_REPLY}" When another opt-out still stands, Hone replies: ` +
    `"${START_STILL_BLOCKED_REPLY}" Otherwise Hone sends no reply. Your carrier or Twilio may also send a standard confirmation.`,
];

/** HELP / INFO. */
export const PUBLIC_SMS_HELP_LINE = `Reply ${PUBLIC_SMS_HELP_WORDS} and Hone replies: "${APPOINTMENT_SMS_HELP_REPLY}"`;
