
export const WAITLIST_SMS_RECONSENT_VERSION = "waitlist_sms_reconsent_v2";
export const WAITLIST_SMS_RECONSENT_VERSION_FIELD = "waitlist_sms_reconsent_version";
export const WAITLIST_SMS_RECONSENT_COPY_PENDING_APPROVAL = true;

export function waitlistSmsReconsentLabel(studio: string, senderNumber: string): string {
  return `Yes, ${studio} may text me from ${senderNumber} about its waitlist, and about any appointment it offers me from it.`;
}

export function waitlistSmsReconsentDisclosure(studio: string, senderNumber: string): readonly string[] {
  return [
    `You earlier turned off texts to this number. Ticking this box and entering the code we text you turns waitlist texts from ${studio} at ${senderNumber} back on, for this waitlist only. If ${studio} changes its number, we will ask again.`,
    `${studio} sends these texts using Hone, its booking software: usually one text for each invitation to book. No marketing. Appointment texts are not affected by this choice.`,
    "Msg & data rates may apply. Reply HELP for help, STOP to opt out. A STOP sent to any studio that uses Hone stops waitlist texts from every studio that uses Hone.",
    "Consent isn't a condition of joining the waitlist. If you don't agree, we email you instead and your place is the same.",
  ];
}

export function waitlistSmsReconsentWording(studio: string, senderNumber: string): string {
  return [waitlistSmsReconsentLabel(studio, senderNumber), ...waitlistSmsReconsentDisclosure(studio, senderNumber)].join("\n");
}

export function waitlistSmsReconsentEmailLine(studio: string): string {
  return `We could not text you this. If you would like ${studio} to text you about its waitlist again, you can turn waitlist texts back on here:`;
}
