
import {
  FREE_TEXT_CLAUSE_BREAKS,
  FREE_TEXT_STOP_PHRASES,
  SMS_HELP_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  SMS_START_KEYWORDS,
} from "./keywords";

export const APPOINTMENT_SMS_CONSENT_VERSION = "appointment_sms_consent_v2";

export const APPOINTMENT_SMS_CONSENT_VERSION_FIELD = "sms_consent_version";

export const APPOINTMENT_SMS_CONSENT_VERSION_V1 = "appointment_sms_consent_v1";
export const APPOINTMENT_SMS_CONSENT_V1 = {
  label: "Text me appointment confirmations and reminders.",
  helper: "You can reply STOP at any time. Email will still be used for appointment messages.",
} as const;

export const APPOINTMENT_SMS_PROGRAM_NAME = "Hone appointment and waitlist texts";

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
  `Texts come from Hone on behalf of the studio you are joining, about this waitlist only: ${WAITLIST_SMS_FREQUENCY}.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out. STOP ends texts from Hone to this phone for every studio, waitlist texts included. START does not turn waitlist texts back on.",
  "Consent isn't a condition of joining. If you say No, we email you instead and your place is the same.",
];

export function appointmentSmsConsentLabel(studioName: string): string {
  const studio = studioName.trim() || "your clinic";
  return `Text me appointment confirmations and reminders from Hone on behalf of ${studio}.`;
}

export const APPOINTMENT_SMS_FREQUENCY =
  "usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again";

export const APPOINTMENT_SMS_CONSENT_DISCLOSURE: ReadonlyArray<string> = [
  `Appointment confirmations and reminders only. Messages: ${APPOINTMENT_SMS_FREQUENCY}.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
  "Consent isn't a condition of booking. Email will still be used for appointment messages.",
];

export function appointmentSmsConsentWording(studioName: string): string {
  return [appointmentSmsConsentLabel(studioName), ...APPOINTMENT_SMS_CONSENT_DISCLOSURE].join("\n");
}

export const FREE_TEXT_STOP_REPLY = "You won't get more texts from this number. Reply START to resubscribe.";

export const FREE_TEXT_STOP_EMAIL_REPLY = "You won't get more texts from this number. Appointment reminders will come by email.";

export const START_RESUMED_REPLY = "Texting is back on for appointment messages from this number.";

export const START_STILL_BLOCKED_REPLY = "We can't turn texts back on from here yet. You'll keep getting appointment reminders by email.";

export const APPOINTMENT_SMS_HELP_REPLY =
  `${APPOINTMENT_SMS_PROGRAM_NAME}: sent by Hone on behalf of your studio. ` +
  `Msg & data rates may apply. Reply STOP to opt out. Help: ${APPOINTMENT_SMS_SUPPORT_EMAIL}`;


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
  "This stops texts from Hone's shared number to that phone, for every studio that uses it, including for client or waitlist records " +
  "added later and any reminder already queued.";

export const PUBLIC_SMS_STOP_SUMMARY =
  `Reply STOP at any time to opt out. ${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages. The other opt-out ` +
  `words and plain requests Hone recognises, and START, are described at ${SMS_TERMS_PATH}.`;

export const PUBLIC_SMS_OPT_OUT_LINES: ReadonlyArray<string> = [
  `Reply ${PUBLIC_SMS_OPT_OUT_WORDS} to opt out. The message must be just that word; capital letters and punctuation at the end do ` +
    "not matter.",
  `Hone also treats these plain requests as an opt-out when they are the whole message, or the part before its first ` +
    `${PUBLIC_SMS_CLAUSE_BREAKS}: ${PUBLIC_SMS_PLAIN_OPT_OUTS}. Capital letters, punctuation and apostrophes do not matter.`,
  `${PUBLIC_SMS_STOP_SCOPE} Email may still be used for appointment messages.`,
];

export const PUBLIC_SMS_OPT_OUT_REPLY_LINES: ReadonlyArray<string> = [
  "After an opt-out word, Hone does not send a reply of its own; your mobile carrier or our provider, Twilio, may send a standard " +
    "confirmation.",
  `After a plain request, Hone replies: "${FREE_TEXT_STOP_REPLY}" If a later START could not lift that opt-out, Hone's reply to ` +
    `the plain request is instead: "${FREE_TEXT_STOP_EMAIL_REPLY}"`,
];

export const PUBLIC_SMS_START_NUMBER_SCOPE = "A START turns texts back on only from the number you send it to.";

export const PUBLIC_SMS_START_LINES: ReadonlyArray<string> = [
  "Before Hone saves replies separately, replying START does not restore texts in Hone. " +
    "A carrier confirmation alone does not mean texts have resumed. The following rules apply only when Hone saves replies separately.",
  `Reply ${PUBLIC_SMS_START_WORDS} to Hone's shared number to ask for texts to resume. ${PUBLIC_SMS_START_NUMBER_SCOPE} It turns back ` +
    "on only appointment texts you had already agreed to with a studio; it never signs you up for anything new, and it does not turn " +
    "waitlist texts back on. Replying YES does not " +
    "turn texts back on.",
  `When texts are back on, Hone replies: "${START_RESUMED_REPLY}" When another opt-out still stands, Hone replies: ` +
    `"${START_STILL_BLOCKED_REPLY}" Otherwise Hone sends no reply. Your carrier or Twilio may also send a standard confirmation.`,
];

export const PUBLIC_SMS_HELP_LINE = `Reply ${PUBLIC_SMS_HELP_WORDS} and Hone replies: "${APPOINTMENT_SMS_HELP_REPLY}"`;
