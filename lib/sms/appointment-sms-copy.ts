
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
