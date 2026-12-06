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

import { gsm7Units, GSM7_SEGMENT_UNITS } from "./gsm7";
import {
  FREE_TEXT_CLAUSE_BREAKS,
  FREE_TEXT_STOP_PHRASES,
  SMS_HELP_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  SMS_START_KEYWORDS,
} from "./keywords";

/**
 * The wording shown with the checkbox now. v3 (HON-93, Privacy review 1.3): the STUDIO is named as the sender and Hone only as the software it
 * uses. A v2 consent ("from Hone on behalf of {studio}") is kept exactly as given and is never rewritten; lib/sms/consent-ledger.ts lists it
 * in RENEWAL_REQUIRED_VERSIONS, so texts pause until the client agrees to this wording themselves.
 */
export const APPOINTMENT_SMS_CONSENT_VERSION = "appointment_sms_consent_v3";
/** The previous wording's version: "Text me appointment confirmations and reminders from Hone on behalf of {studio}." */
export const APPOINTMENT_SMS_CONSENT_VERSION_V2 = "appointment_sms_consent_v2";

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

/** The program, named for the studio that sends it. `studioName` is the server-resolved display name (lib/sms/studio-display-name.ts). */
export function appointmentSmsProgramName(studioName: string): string {
  return `${studioName} appointment texts`;
}
/** How the public pages name the program in general, since each studio runs its own. */
export const APPOINTMENT_SMS_PROGRAM_NAME = "Studio appointment and waitlist texts";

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
  `Texts come from the studio you are joining, about this waitlist only: ${WAITLIST_SMS_FREQUENCY}. Sent using Hone, the studio's booking software.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out. Your Yes covers this studio's waitlist only.",
  // BROADER THAN STUDIO (Sam's decision 5): any STOP suppresses waitlist texts at every studio (lib/sms/phone-suppression-lookup.ts).
  "A STOP sent to any studio that uses Hone also stops waitlist texts from every studio that uses Hone.",
  "Consent isn't a condition of joining. If you say No, we email you instead and your place is the same.",
];

/** The checkbox label. `studioName` is the server-resolved studio name, never form input. */
export function appointmentSmsConsentLabel(studioName: string): string {
  const studio = studioName.trim() || "your studio";
  return `Text me appointment confirmations and reminders from ${studio}.`;
}

/** The disclosure lines under the label, in order. */
/** Frequency, in one place: the form, the evidence page and the policies' wording all follow this. A reschedule creates a new booking with its own reminders. */
export const APPOINTMENT_SMS_FREQUENCY =
  "usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again";

export const APPOINTMENT_SMS_CONSENT_DISCLOSURE: ReadonlyArray<string> = [
  `Appointment confirmations and reminders only. Messages: ${APPOINTMENT_SMS_FREQUENCY}.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
  "Consent isn't a condition of booking. Email will still be used for appointment messages.",
  "Sent using Hone, the studio's booking software.",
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

const HELP_BODY = "Msg & data rates may apply. Reply STOP to opt out.";
const HONE_HELP = `Help: ${APPOINTMENT_SMS_SUPPORT_EMAIL} (Hone, booking software)`;

/** Reply to HELP and INFO when the number texted is not one studio's approved number. Names no studio. One GSM-7 segment. */
export const APPOINTMENT_SMS_HELP_REPLY = `Appointment texts. ${HELP_BODY} ${HONE_HELP}`;

const fitsOneSegment = (t: string) => {
  const u = gsm7Units(t);
  return u !== null && u <= GSM7_SEGMENT_UNITS;
};
const HELP_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** E.164, as 0429's studio_sms_identities check allows it. */
const HELP_E164 = /^\+[1-9]\d{7,14}$/;

/** A contact as the HELP reply prints it: an email as is; an E.164 number grouped when North American, otherwise as confirmed. */
const usableContact = (v: string | null | undefined) => {
  const t = (v ?? "").trim();
  if (HELP_EMAIL.test(t)) return t;
  if (!HELP_E164.test(t)) return null;
  const nanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(t);
  return nanp ? `+1 ${nanp[1]}-${nanp[2]}-${nanp[3]}` : t;
};

/**
 * Reply to HELP and INFO sent from a studio's own number (Sam's decisions 2 and 3, 6 Dec 2026): the studio's display name, the rates, how to
 * opt out, and the texting contact the studio's owner CONFIRMED (an email address or an E.164 phone number, 0429's studio_sms_identities,
 * through lib/sms/help-reply-studio.ts) or, without one, Hone support said plainly. Never the post-care address or the owner's account
 * address. ALWAYS
 * one GSM-7 segment: a contact that does not fit falls back to Hone support, and a name that still does not fit (or is not GSM-7) gives the
 * reply that names no studio. Never truncates a name or an address.
 */
export function appointmentSmsHelpReply(input: { studioName: string; contact: string | null }): string {
  const studio = input.studioName.trim();
  if (!studio) return APPOINTMENT_SMS_HELP_REPLY;
  const head = `${appointmentSmsProgramName(studio)}. ${HELP_BODY}`;
  const contact = usableContact(input.contact);
  if (contact) {
    const withContact = `${head} Help: ${contact}`;
    if (fitsOneSegment(withContact)) return withContact;
  }
  const withHone = `${head} ${HONE_HELP}`;
  return fitsOneSegment(withHone) ? withHone : APPOINTMENT_SMS_HELP_REPLY;
}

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
 * What a STOP blocks, with per-studio senders (0423: every text leaves from the studio's own approved number). Every public page states
 * STOP's scope with THIS sentence, and it says exactly what tests/lib/sms/stop-scope-behaviours.test.ts proves: a STOP blocks appointment
 * texts from the number it was sent to (1, 2), an unknown destination blocks every studio (3), and ANY STOP blocks waitlist texts at every
 * studio (4) -- the waitlist part is BROADER THAN STUDIO and is stated as such (Sam's decision 5, 6 Dec 2026). Re-reviewed by Privacy.
 */
export const PUBLIC_SMS_STOP_SCOPE =
  "This stops appointment texts from that studio's number to that phone, including for client records added later and any reminder " +
  "already queued; texts from other studios' numbers continue. It also stops waitlist texts to that phone from every studio that uses " +
  "Hone. If we cannot tell which number the STOP was sent to, it stops texts from every studio.";

/**
 * The STOP line on every page a studio's text links to (components/sms/StudioLinkHeader.tsx). Exactly the enforced scope: the studio's own
 * texts stop, and (BROADER THAN STUDIO) waitlist texts stop at every studio. `studioName` is the display name the texts carry.
 */
export function studioLinkStopLine(studioName: string): string {
  return (
    `To stop texts from ${studioName}, reply STOP to any text from ${studioName}. ` +
    "A STOP also stops waitlist texts from every studio that uses Hone."
  );
}

/** The short form for /terms and /sms-terms (privacy prints Privacy's 4c paragraph, which carries the same scope sentence). */
export const PUBLIC_SMS_STOP_SUMMARY =
  `Reply STOP at any time to opt out. ${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages. The other opt-out ` +
  `words and plain requests that count as an opt-out, and START, are described at ${SMS_TERMS_PATH}.`;

/** How an opt-out is recognised: the keywords, then the plain requests. */
export const PUBLIC_SMS_OPT_OUT_LINES: ReadonlyArray<string> = [
  `Reply ${PUBLIC_SMS_OPT_OUT_WORDS} to opt out. The message must be just that word; capital letters and punctuation at the end do ` +
    "not matter.",
  `These plain requests also count as an opt-out when they are the whole message, or the part before its first ` +
    `${PUBLIC_SMS_CLAUSE_BREAKS}: ${PUBLIC_SMS_PLAIN_OPT_OUTS}. Capital letters, punctuation and apostrophes do not matter.`,
  `${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages.`,
];

/** What is sent back after an opt-out: no reply of its own for a keyword, one line for a plain request. */
export const PUBLIC_SMS_OPT_OUT_REPLY_LINES: ReadonlyArray<string> = [
  "After an opt-out word, no reply of its own is sent from the studio's number; your mobile carrier or our provider, Twilio, may send a " +
    "standard confirmation.",
  `After a plain request, the studio's number replies: "${FREE_TEXT_STOP_REPLY}" If a later START could not lift that opt-out, the ` +
    `reply to the plain request is instead: "${FREE_TEXT_STOP_EMAIL_REPLY}"`,
];

/** START / UNSTOP: what it does and every reply Hone can send to it. */
export const PUBLIC_SMS_START_LINES: ReadonlyArray<string> = [
  `Reply ${PUBLIC_SMS_START_WORDS} to the same studio number to ask for texts to resume. It turns back on only appointment texts from ` +
    "that number that you had already agreed to; it never signs you up for anything new, and it does not turn waitlist texts back on. " +
    "Replying YES does not turn texts back on.",
  `When texts are back on, the studio's number replies: "${START_RESUMED_REPLY}" When another opt-out still stands, it replies: ` +
    `"${START_STILL_BLOCKED_REPLY}" Otherwise no reply is sent. Your carrier or Twilio may also send a standard confirmation.`,
];

/** HELP / INFO, with one example of each reply a studio's number can send. */
export const PUBLIC_SMS_HELP_LINE =
  `Reply ${PUBLIC_SMS_HELP_WORDS} and the studio's number replies with the studio's name, the rates, how to opt out and the contact ` +
  `the studio confirmed for its texts (an email address or a phone number), for example: ` +
  `"${appointmentSmsHelpReply({ studioName: "Glow Studio", contact: "hello@glow.example" })}" A studio ` +
  `that has not confirmed a texting contact points you to Hone's support address instead: ` +
  `"${appointmentSmsHelpReply({ studioName: "Glow Studio", contact: null })}"`;
