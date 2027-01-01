
export const WAITLIST_SMS_RECONSENT_VERSION = "waitlist_sms_reconsent_v5";
export const WAITLIST_SMS_RECONSENT_VERSION_FIELD = "waitlist_sms_reconsent_version";
export const WAITLIST_SMS_RECONSENT_SENDER_FIELD = "waitlist_sms_reconsent_sender";
export const WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD = "waitlist_sms_reconsent_sender_proof";

export function waitlistSmsReconsentLabel(studio: string, senderNumber: string): string {
  return `Yes, ${studio} may text me from ${senderNumber} about its waitlist, and about any appointment it offers me from it.`;
}

export function waitlistTextsStartStep(studio: string, senderNumber: string): string {
  return `Tick the box below and ask for a code. We never text a code to a phone that has ever replied STOP, even after a START. If you previously stopped ${studio}'s waitlist texts and still want them, text START to ${senderNumber}. You can also choose email only.`;
}

export function waitlistSmsReconsentDisclosure(studio: string, senderNumber: string): readonly string[] {
  return [
    `Entering the code we text you confirms you want waitlist texts from ${studio} at ${senderNumber}, for this waitlist only. If ${studio} changes its number, we will ask again.`,
    `${studio} sends these texts using Hone, its booking software: usually one text for each invitation to book. No marketing. Appointment texts are not affected by this choice.`,
    "Msg & data rates may apply. Reply HELP for help, STOP to opt out. A STOP stops texts from the number you send it to, waitlist texts included. Text START to that same number to request texts again. Other STOPs may still apply.",
    "Consent isn't a condition of joining the waitlist. If you don't agree, we email you instead and your place is the same.",
  ];
}

export function waitlistSmsReconsentWording(studio: string, senderNumber: string): string {
  return [waitlistSmsReconsentLabel(studio, senderNumber), ...waitlistSmsReconsentDisclosure(studio, senderNumber)].join("\n");
}

export function waitlistSmsCodeRequestedMessage(senderNumber: string): string {
  return `If a code arrives, enter it here. We never send a code to a phone that has ever replied STOP. If you previously stopped waitlist texts, you can text START to ${senderNumber}, or choose email only.`;
}

export function waitlistEmailOnlyWording(studio: string): string {
  return `Email only: ${studio} will send me its waitlist messages, including any offer of an appointment, by email, not by text. My place on the waitlist is the same.`;
}

export function waitlistSmsReconsentEmailLine(studio: string): string {
  return `To choose how ${studio} reaches you about its waitlist, by text or by email only, use this link:`;
}
