
export const WAITLIST_SMS_RECONSENT_VERSION = "waitlist_sms_reconsent_v3";
export const WAITLIST_SMS_RECONSENT_VERSION_FIELD = "waitlist_sms_reconsent_version";
export const WAITLIST_SMS_RECONSENT_COPY_PENDING_APPROVAL = true;

export function waitlistSmsReconsentLabel(studio: string, senderNumber: string): string {
  return `Yes, ${studio} may text me from ${senderNumber} about its waitlist, and about any appointment it offers me from it.`;
}

export function waitlistTextsStartStep(studio: string, senderNumber: string): string {
  return `First, text START to ${senderNumber} from your mobile. Then tick the box below and ask for a code. If you already get texts from ${studio}, you can skip the START text.`;
}

export function waitlistSmsReconsentDisclosure(studio: string, senderNumber: string): readonly string[] {
  return [
    `Entering the code we text you confirms you want waitlist texts from ${studio} at ${senderNumber}, for this waitlist only. If ${studio} changes its number, we will ask again.`,
    `${studio} sends these texts using Hone, its booking software: usually one text for each invitation to book. No marketing. Appointment texts are not affected by this choice.`,
    "Msg & data rates may apply. Reply HELP for help, STOP to opt out. A STOP sent to any studio that uses Hone stops waitlist texts from every studio that uses Hone.",
    "Consent isn't a condition of joining the waitlist. If you don't agree, we email you instead and your place is the same.",
  ];
}

export function waitlistSmsReconsentWording(studio: string, senderNumber: string): string {
  return [waitlistSmsReconsentLabel(studio, senderNumber), ...waitlistSmsReconsentDisclosure(studio, senderNumber)].join("\n");
}

export function waitlistSmsCodeRequestedMessage(senderNumber: string): string {
  return `If this number can get texts from us, a code is on its way. If none arrives in a few minutes, text START to ${senderNumber} and ask again.`;
}

export function waitlistEmailOnlyWording(studio: string): string {
  return `Email only: ${studio} will send me its waitlist messages, including any offer of an appointment, by email, not by text. My place on the waitlist is the same.`;
}

export function waitlistSmsReconsentEmailLine(studio: string): string {
  return `To choose how ${studio} reaches you about its waitlist, by text or by email only, use this link:`;
}
