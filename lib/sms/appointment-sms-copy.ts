
import { gsm7Units, GSM7_SEGMENT_UNITS } from "./gsm7";
import {
  FREE_TEXT_CLAUSE_BREAKS,
  FREE_TEXT_STOP_PHRASES,
  SMS_HELP_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  SMS_START_KEYWORDS,
} from "./keywords";

export const APPOINTMENT_SMS_CONSENT_VERSION = "appointment_sms_consent_v3";
export const APPOINTMENT_SMS_CONSENT_VERSION_V2 = "appointment_sms_consent_v2";

export const APPOINTMENT_SMS_CONSENT_VERSION_FIELD = "sms_consent_version";

export const APPOINTMENT_SMS_CONSENT_VERSION_V1 = "appointment_sms_consent_v1";
export const APPOINTMENT_SMS_CONSENT_V1 = {
  label: "Text me appointment confirmations and reminders.",
  helper: "You can reply STOP at any time. Email will still be used for appointment messages.",
} as const;

export function appointmentSmsProgramName(studioName: string): string {
  return `${studioName} appointment texts`;
}
export const APPOINTMENT_SMS_PROGRAM_NAME = "Studio appointment and waitlist texts";

export const APPOINTMENT_SMS_SUPPORT_EMAIL = "support@hone.care";

export const APPOINTMENT_SMS_PRIVACY_PATH = "/privacy#appointment-text-messages";
export const APPOINTMENT_SMS_TERMS_PATH = "/terms#appointment-text-messages";
export const SMS_TERMS_PATH = "/sms-terms";

export const WAITLIST_SMS_FREQUENCY = "usually one text when you join and one for each invitation to book";
export const APPOINTMENT_SMS_AUDIENCE =
  "Appointment texts go to clients who opted in on that studio's booking form; they then cover that client's appointments at that studio, including ones the studio books for them.";
export const WAITLIST_SMS_AUDIENCE =
  "Waitlist texts are sent only to people who answered Yes on the studio's waitlist form themselves. A consent a studio records on someone's behalf is not enough on its own.";

export const WAITLIST_SMS_NOTICE_LINES: ReadonlyArray<string> = [
  `Texts come from the studio you are joining, about this waitlist only: ${WAITLIST_SMS_FREQUENCY}. Sent using Hone, the studio's booking software.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out. Your Yes covers this studio's waitlist only.",
  "A STOP stops texts from the number you send it to, waitlist texts included. A START to that same number turns them back on.",
  "Consent isn't a condition of joining. If you say No, we email you instead and your place is the same.",
];

export function appointmentSmsConsentLabel(studioName: string): string {
  const studio = studioName.trim() || "your studio";
  return `Text me appointment confirmations and reminders from ${studio}.`;
}

export const APPOINTMENT_SMS_FREQUENCY =
  "usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again";

export const APPOINTMENT_SMS_CONSENT_DISCLOSURE: ReadonlyArray<string> = [
  `Appointment confirmations and reminders only. Messages: ${APPOINTMENT_SMS_FREQUENCY}.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
  "Consent isn't a condition of booking. Email will still be used for appointment messages.",
  "Sent using Hone, the studio's booking software.",
];

export function appointmentSmsConsentWording(studioName: string): string {
  return [appointmentSmsConsentLabel(studioName), ...APPOINTMENT_SMS_CONSENT_DISCLOSURE].join("\n");
}

export const FREE_TEXT_STOP_REPLY = "You won't get more texts from this number. Reply START to resubscribe.";

export function freeTextStopReply(startNumber: string | null): string {
  return startNumber ? `You won't get more texts from this number. Reply START to ${startNumber} to resubscribe.` : FREE_TEXT_STOP_REPLY;
}

export const FREE_TEXT_STOP_EMAIL_REPLY = "You won't get more texts from this number. Appointment reminders will come by email.";

export const START_RESUMED_REPLY = "Texting is back on for appointment messages from this number.";

export const START_STILL_BLOCKED_REPLY = "We can't turn texts back on from here yet. Any messages we send you will come by email.";

export function startWaitlistResumedReply(studio: string): string {
  return `Texts from ${studio} are back on for its waitlist.`;
}

export function startBothResumedReply(studio: string): string {
  return `Texts from ${studio} are back on, for appointments and its waitlist.`;
}

export function startEmailOnlyKeptReply(studio: string): string {
  return `You chose email only for ${studio}'s waitlist, so its waitlist messages stay by email.`;
}

const HELP_BODY = "Msg & data rates may apply. Reply STOP to opt out.";
const HONE_HELP = `Help: ${APPOINTMENT_SMS_SUPPORT_EMAIL} (Hone, booking software)`;

export const APPOINTMENT_SMS_HELP_REPLY = `Appointment texts. ${HELP_BODY} ${HONE_HELP}`;

const fitsOneSegment = (t: string) => {
  const u = gsm7Units(t);
  return u !== null && u <= GSM7_SEGMENT_UNITS;
};
const HELP_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HELP_E164 = /^\+[1-9]\d{7,14}$/;

const usableContact = (v: string | null | undefined) => {
  const t = (v ?? "").trim();
  if (HELP_EMAIL.test(t)) return t;
  if (!HELP_E164.test(t)) return null;
  const nanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(t);
  return nanp ? `+1 ${nanp[1]}-${nanp[2]}-${nanp[3]}` : t;
};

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


function orList(items: ReadonlyArray<string>): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

export const PUBLIC_SMS_OPT_OUT_WORDS = orList(SMS_OPT_OUT_KEYWORDS);

export const PUBLIC_SMS_START_WORDS = orList(SMS_START_KEYWORDS);

export const PUBLIC_SMS_HELP_WORDS = orList(SMS_HELP_KEYWORDS);

export const PUBLIC_SMS_CLAUSE_BREAKS = orList(FREE_TEXT_CLAUSE_BREAKS.map((b) => b.name));

export const PUBLIC_SMS_PLAIN_OPT_OUTS = orList(FREE_TEXT_STOP_PHRASES.map((p) => `"${p}"`));

export const PUBLIC_SMS_STOP_SCOPE =
  "This stops texts to that phone from the number it was sent to, appointment and waitlist texts alike, including any reminder " +
  "already queued; texts from other numbers continue. A START to the same number turns that number's texts back on. If we cannot " +
  "tell which number a STOP went to, it stops texts from every number and START cannot undo it.";

export const PUBLIC_SMS_SHARED_NUMBER_LINE =
  "Some studios that have no approved number of their own send their texts from a shared notification number that Hone " +
  "operates; each text from it names the studio it is from. For that number, the lines above work the same way: a STOP to it stops " +
  "texts from it, appointment and waitlist texts alike, for every studio that uses it; a START to it turns them back on; and HELP to it is answered with " +
  "Hone's support address.";

export function studioLinkStopLine(studioName: string): string {
  return (
    `To stop texts from ${studioName}, reply STOP to any text from ${studioName}. ` +
    "A STOP stops texts from that number only, waitlist texts included; a START to the same number turns them back on."
  );
}

export const PUBLIC_SMS_STOP_SUMMARY =
  `Reply STOP at any time to opt out. ${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages. The other opt-out ` +
  `words and plain requests that count as an opt-out, and START, are described at ${SMS_TERMS_PATH}.`;

export const PUBLIC_SMS_OPT_OUT_LINES: ReadonlyArray<string> = [
  `Reply ${PUBLIC_SMS_OPT_OUT_WORDS} to opt out. The message must be just that word; capital letters and punctuation at the end do ` +
    "not matter.",
  `These plain requests also count as an opt-out when they are the whole message, or the part before its first ` +
    `${PUBLIC_SMS_CLAUSE_BREAKS}: ${PUBLIC_SMS_PLAIN_OPT_OUTS}. Capital letters, punctuation and apostrophes do not matter.`,
  `${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages.`,
];

export const PUBLIC_SMS_OPT_OUT_REPLY_LINES: ReadonlyArray<string> = [
  "After an opt-out word, no reply of its own is sent from the studio's number; your mobile carrier or our provider, Twilio, may send a " +
    "standard confirmation.",
  `After a plain request, the studio's number replies: "${freeTextStopReply("[studio number]")}" If a later START could not lift that opt-out, the ` +
    `reply to the plain request is instead: "${FREE_TEXT_STOP_EMAIL_REPLY}"`,
];

export const PUBLIC_SMS_START_LINES: ReadonlyArray<string> = [
  "Before Hone saves replies separately, replying START does not restore texts in Hone. " +
    "A carrier confirmation alone does not mean texts have resumed. The following rules apply only when Hone saves replies separately.",
  `Reply ${PUBLIC_SMS_START_WORDS} to the same studio number to ask for texts from it to resume. It turns back on only texts from ` +
    "that number that you had already agreed to, appointment and waitlist texts alike, except that studio's waitlist texts if you " +
    "chose email only for its waitlist. It never signs you up for anything new. " +
    "Replying YES does not turn texts back on.",
  `The studio's number replies with what your START turned back on. Appointment texts: "${START_RESUMED_REPLY}" The studio's ` +
    `waitlist texts: "${startWaitlistResumedReply("[studio]")}" Both: "${startBothResumedReply("[studio]")}" If you chose email only ` +
    `for that studio's waitlist, the reply says: "${startEmailOnlyKeptReply("[studio]")}" If nothing could be turned back on, ` +
    `it replies: "${START_STILL_BLOCKED_REPLY}" A START with no opt-out to lift gets no reply unless another opt-out still stands, ` +
    "and if we cannot check, no reply is sent. Your carrier or Twilio may also send a standard confirmation.",
];

export const PUBLIC_SMS_HELP_LINE =
  `Reply ${PUBLIC_SMS_HELP_WORDS} and the studio's number replies with the studio's name, the rates, how to opt out and the contact ` +
  `the studio confirmed for its texts (an email address or a phone number), for example: ` +
  `"${appointmentSmsHelpReply({ studioName: "Glow Studio", contact: "hello@glow.example" })}" A studio ` +
  `that has not confirmed a texting contact points you to Hone's support address instead: ` +
  `"${appointmentSmsHelpReply({ studioName: "Glow Studio", contact: null })}"`;
